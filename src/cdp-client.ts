import WebSocket from "ws";
import { writeFile } from "node:fs/promises";
import type {
  CdpClientOptions,
  ChromeTarget,
  ChromeVersion,
  ConsoleEntry,
  KeyModifiers,
  NetworkEntry,
} from "./types.js";

interface PendingCommand {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
  method: string;
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string; data?: string };
}

interface KeySpec {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  text?: string;
}

const NAMED_KEYS: Record<string, KeySpec> = {
  Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  Backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  Delete: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  Home: { key: "Home", code: "Home", windowsVirtualKeyCode: 36 },
  End: { key: "End", code: "End", windowsVirtualKeyCode: 35 },
  PageUp: { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
  PageDown: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  Space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  " ": { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
};

export class ChromeCdpClient {
  private readonly cdpUrl: string;
  private readonly defaultTimeoutMs: number;
  private readonly maxConsoleEntries: number;
  private readonly maxNetworkEntries: number;

  private ws: WebSocket | null = null;
  private activeTargetId: string | null = null;
  private nextCommandId = 1;
  private pending = new Map<number, PendingCommand>();

  private consoleLogs: ConsoleEntry[] = [];
  private consoleSeq = 1;
  private networkMap = new Map<string, NetworkEntry>();
  private networkOrder: string[] = [];
  private loadWaiters: Array<() => void> = [];

  constructor(options: CdpClientOptions) {
    this.cdpUrl = options.cdpUrl.replace(/\/+$/, "");
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000;
    this.maxConsoleEntries = options.maxConsoleEntries ?? 500;
    this.maxNetworkEntries = options.maxNetworkEntries ?? 500;
  }

  public getCdpUrl(): string {
    return this.cdpUrl;
  }

  public getActiveTargetId(): string | null {
    return this.activeTargetId;
  }

  private async fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
    const url = `${this.cdpUrl}${path}`;
    let res: Response;
    try {
      res = await fetch(url, init);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Tidak dapat terhubung ke Chrome CDP di ${this.cdpUrl} (${msg}). ` +
          `Pastikan Google Chrome dijalankan dengan flag --remote-debugging-port=9222.`
      );
    }

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Chrome CDP HTTP ${res.status} pada ${path}: ${body || res.statusText}`);
    }

    return (await res.json()) as T;
  }

  public async getVersion(): Promise<ChromeVersion> {
    return this.fetchJson<ChromeVersion>("/json/version");
  }

  public async listTabs(includeAll = false): Promise<ChromeTarget[]> {
    const targets = await this.fetchJson<ChromeTarget[]>("/json/list");
    if (includeAll) {
      return targets;
    }
    return targets.filter((t) => t.type === "page");
  }

  public async newTab(url?: string): Promise<ChromeTarget> {
    const query = url ? `?${encodeURIComponent(url)}` : "";
    const path = `/json/new${query}`;

    // Chrome >= 111 requires PUT for /json/new; fall back to GET for older builds.
    let target: ChromeTarget;
    try {
      target = await this.fetchJson<ChromeTarget>(path, { method: "PUT" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes("HTTP 405")) {
        target = await this.fetchJson<ChromeTarget>(path, { method: "GET" });
      } else {
        throw err;
      }
    }

    await this.attachToTarget(target);
    return target;
  }

  public async selectTab(targetId: string): Promise<ChromeTarget> {
    const tabs = await this.listTabs(true);
    const target = tabs.find((t) => t.id === targetId);
    if (!target) {
      throw new Error(`Tab dengan targetId "${targetId}" tidak ditemukan.`);
    }

    // Bring tab to foreground in Chrome (best-effort)
    try {
      await fetch(`${this.cdpUrl}/json/activate/${encodeURIComponent(targetId)}`);
    } catch {
      // Ignore activation errors in headless mode
    }

    await this.attachToTarget(target);
    return target;
  }

  public async closeTab(targetId: string): Promise<void> {
    if (this.activeTargetId === targetId) {
      this.disconnect();
    }
    const url = `${this.cdpUrl}/json/close/${encodeURIComponent(targetId)}`;
    const res = await fetch(url);
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Gagal menutup tab ${targetId}: HTTP ${res.status} ${body}`);
    }
  }

  public async ensureAttached(): Promise<string> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN && this.activeTargetId) {
      return this.activeTargetId;
    }

    const tabs = await this.listTabs(false);
    let target: ChromeTarget | undefined;

    if (this.activeTargetId) {
      target = tabs.find((t) => t.id === this.activeTargetId);
    }

    if (!target) {
      target = tabs.find((t) => !t.url.startsWith("devtools://")) ?? tabs[0];
    }

    if (!target) {
      target = await this.newTab("about:blank");
      return target.id;
    }

    await this.attachToTarget(target);
    return target.id;
  }

  private async attachToTarget(target: ChromeTarget): Promise<void> {
    if (!target.webSocketDebuggerUrl) {
      throw new Error(
        `Tab "${target.id}" tidak memiliki webSocketDebuggerUrl (mungkin sudah di-attach DevTools lain).`
      );
    }

    if (
      this.ws &&
      this.ws.readyState === WebSocket.OPEN &&
      this.activeTargetId === target.id
    ) {
      return;
    }

    this.disconnect();
    this.clearBuffers();

    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(target.webSocketDebuggerUrl!);
      const connectTimer = setTimeout(() => {
        socket.terminate();
        reject(new Error(`Timeout saat membuka koneksi CDP WebSocket ke tab ${target.id}`));
      }, this.defaultTimeoutMs);

      socket.once("open", () => {
        clearTimeout(connectTimer);
        this.ws = socket;
        this.activeTargetId = target.id;
        resolve();
      });

      socket.once("error", (err) => {
        clearTimeout(connectTimer);
        reject(new Error(`Gagal membuka CDP WebSocket: ${err.message}`));
      });

      socket.on("message", (raw) => {
        this.handleMessage(raw.toString("utf8"));
      });

      socket.on("close", () => {
        if (this.ws === socket) {
          this.ws = null;
          this.rejectAllPending(new Error("Koneksi CDP WebSocket terputus."));
        }
      });
    });

    // Enable core CDP domains for inspection and navigation events
    await Promise.all([
      this.send("Page.enable"),
      this.send("Runtime.enable"),
      this.send("Network.enable"),
    ]);
  }

  public disconnect(): void {
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      try {
        socket.close();
      } catch {
        socket.terminate();
      }
    }
    this.activeTargetId = null;
    this.rejectAllPending(new Error("Koneksi CDP ditutup."));
  }

  private clearBuffers(): void {
    this.consoleLogs = [];
    this.networkMap.clear();
    this.networkOrder = [];
  }

  private rejectAllPending(error: Error): void {
    for (const [, cmd] of this.pending) {
      clearTimeout(cmd.timer);
      cmd.reject(error);
    }
    this.pending.clear();
    this.loadWaiters = [];
  }

  private handleMessage(raw: string): void {
    let msg: CdpMessage;
    try {
      msg = JSON.parse(raw) as CdpMessage;
    } catch {
      return;
    }

    if (typeof msg.id === "number") {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(
          new Error(`CDP error pada ${pending.method}: ${msg.error.message} (${msg.error.code})`)
        );
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    if (msg.method) {
      this.handleEvent(msg.method, msg.params ?? {});
    }
  }

  private handleEvent(method: string, params: Record<string, unknown>): void {
    switch (method) {
      case "Page.loadEventFired": {
        const waiters = this.loadWaiters.splice(0);
        for (const fn of waiters) fn();
        break;
      }

      case "Runtime.consoleAPICalled": {
        const type = String(params.type ?? "log");
        const args = Array.isArray(params.args) ? params.args : [];
        const text = args
          .map((arg: Record<string, unknown>) => {
            if (arg.value !== undefined) {
              return typeof arg.value === "string" ? arg.value : JSON.stringify(arg.value);
            }
            if (typeof arg.description === "string") return arg.description;
            if (typeof arg.unserializableValue === "string") return arg.unserializableValue;
            return `[${String(arg.type ?? "unknown")}]`;
          })
          .join(" ");

        const stack = params.stackTrace as
          | { callFrames?: Array<{ url?: string; lineNumber?: number; columnNumber?: number }> }
          | undefined;
        const frame = stack?.callFrames?.[0];

        this.pushConsoleEntry({
          id: this.consoleSeq++,
          timestamp: new Date().toISOString(),
          level: type,
          text,
          url: frame?.url,
          lineNumber: frame?.lineNumber,
          columnNumber: frame?.columnNumber,
        });
        break;
      }

      case "Runtime.exceptionThrown": {
        const details = params.exceptionDetails as
          | {
              text?: string;
              url?: string;
              lineNumber?: number;
              columnNumber?: number;
              exception?: { description?: string; value?: unknown };
            }
          | undefined;
        const text =
          details?.exception?.description ??
          (details?.exception?.value !== undefined ? String(details.exception.value) : undefined) ??
          details?.text ??
          "Uncaught exception";

        this.pushConsoleEntry({
          id: this.consoleSeq++,
          timestamp: new Date().toISOString(),
          level: "error",
          text,
          url: details?.url,
          lineNumber: details?.lineNumber,
          columnNumber: details?.columnNumber,
        });
        break;
      }

      case "Network.requestWillBeSent": {
        const requestId = String(params.requestId ?? "");
        const request = params.request as { url?: string; method?: string } | undefined;
        if (!requestId || !request?.url) break;

        const entry: NetworkEntry = {
          requestId,
          url: request.url,
          method: request.method ?? "GET",
          resourceType: typeof params.type === "string" ? params.type : undefined,
          startTime: Date.now(),
        };
        this.recordNetworkEntry(entry);
        break;
      }

      case "Network.responseReceived": {
        const requestId = String(params.requestId ?? "");
        const response = params.response as
          | { status?: number; statusText?: string; mimeType?: string; url?: string }
          | undefined;
        const existing = this.networkMap.get(requestId);
        if (existing && response) {
          existing.status = response.status;
          existing.statusText = response.statusText;
          existing.mimeType = response.mimeType;
          if (typeof params.type === "string") {
            existing.resourceType = params.type;
          }
        }
        break;
      }

      case "Network.loadingFinished": {
        const requestId = String(params.requestId ?? "");
        const existing = this.networkMap.get(requestId);
        if (existing) {
          existing.endTime = Date.now();
          existing.durationMs = existing.endTime - existing.startTime;
        }
        break;
      }

      case "Network.loadingFailed": {
        const requestId = String(params.requestId ?? "");
        const existing = this.networkMap.get(requestId);
        if (existing) {
          existing.failed = true;
          existing.errorText = typeof params.errorText === "string" ? params.errorText : "Failed";
          existing.endTime = Date.now();
          existing.durationMs = existing.endTime - existing.startTime;
        }
        break;
      }
    }
  }

  private pushConsoleEntry(entry: ConsoleEntry): void {
    this.consoleLogs.push(entry);
    if (this.consoleLogs.length > this.maxConsoleEntries) {
      this.consoleLogs.splice(0, this.consoleLogs.length - this.maxConsoleEntries);
    }
  }

  private recordNetworkEntry(entry: NetworkEntry): void {
    if (!this.networkMap.has(entry.requestId)) {
      this.networkOrder.push(entry.requestId);
    }
    this.networkMap.set(entry.requestId, entry);

    while (this.networkOrder.length > this.maxNetworkEntries) {
      const oldest = this.networkOrder.shift();
      if (oldest) {
        this.networkMap.delete(oldest);
      }
    }
  }

  public async send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = this.defaultTimeoutMs
  ): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      await this.ensureAttached();
    }

    const socket = this.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      throw new Error("Tidak ada koneksi CDP aktif.");
    }

    const id = this.nextCommandId++;
    const payload = JSON.stringify({ id, method, params });

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout (${timeoutMs}ms) menunggu respons CDP untuk ${method}`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
        method,
      });

      socket.send(payload, (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(new Error(`Gagal mengirim perintah CDP ${method}: ${err.message}`));
        }
      });
    });
  }

  private waitForLoadEvent(timeoutMs: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const onLoad = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const idx = this.loadWaiters.indexOf(onLoad);
        if (idx >= 0) this.loadWaiters.splice(idx, 1);
        resolve(false);
      }, timeoutMs);

      this.loadWaiters.push(onLoad);
    });
  }

  public async navigate(
    url: string,
    waitForLoad = true,
    timeoutMs = 15_000
  ): Promise<{ url: string; title: string; loaded: boolean; errorText?: string }> {
    await this.ensureAttached();
    const loadPromise = waitForLoad ? this.waitForLoadEvent(timeoutMs) : Promise.resolve(true);

    const navResult = await this.send<{ frameId?: string; errorText?: string }>("Page.navigate", {
      url,
    });

    if (navResult.errorText) {
      return { url, title: "", loaded: false, errorText: navResult.errorText };
    }

    const loaded = await loadPromise;
    const info = await this.evaluate<{ url: string; title: string }>(
      "({ url: window.location.href, title: document.title })"
    );

    return {
      url: info?.url ?? url,
      title: info?.title ?? "",
      loaded,
    };
  }

  public async goBack(): Promise<{ navigated: boolean; url: string; title: string }> {
    await this.ensureAttached();
    const history = await this.send<{
      currentIndex: number;
      entries: Array<{ id: number; url: string; title: string }>;
    }>("Page.getNavigationHistory");

    if (history.currentIndex <= 0) {
      const current = history.entries[history.currentIndex];
      return {
        navigated: false,
        url: current?.url ?? "",
        title: current?.title ?? "",
      };
    }

    const prev = history.entries[history.currentIndex - 1];
    const loadPromise = this.waitForLoadEvent(10_000);
    await this.send("Page.navigateToHistoryEntry", { entryId: prev.id });
    await loadPromise;
    const info = await this.evaluate<{ url: string; title: string }>(
      "({ url: window.location.href, title: document.title })"
    );
    return {
      navigated: true,
      url: info?.url ?? prev.url,
      title: info?.title ?? prev.title,
    };
  }

  public async goForward(): Promise<{ navigated: boolean; url: string; title: string }> {
    await this.ensureAttached();
    const history = await this.send<{
      currentIndex: number;
      entries: Array<{ id: number; url: string; title: string }>;
    }>("Page.getNavigationHistory");

    if (history.currentIndex >= history.entries.length - 1) {
      const current = history.entries[history.currentIndex];
      return {
        navigated: false,
        url: current?.url ?? "",
        title: current?.title ?? "",
      };
    }

    const next = history.entries[history.currentIndex + 1];
    const loadPromise = this.waitForLoadEvent(10_000);
    await this.send("Page.navigateToHistoryEntry", { entryId: next.id });
    await loadPromise;
    const info = await this.evaluate<{ url: string; title: string }>(
      "({ url: window.location.href, title: document.title })"
    );
    return {
      navigated: true,
      url: info?.url ?? next.url,
      title: info?.title ?? next.title,
    };
  }

  public async reload(ignoreCache = false, timeoutMs = 15_000): Promise<{ loaded: boolean }> {
    await this.ensureAttached();
    const loadPromise = this.waitForLoadEvent(timeoutMs);
    await this.send("Page.reload", { ignoreCache });
    const loaded = await loadPromise;
    return { loaded };
  }

  public async evaluate<T = unknown>(expression: string, awaitPromise = true): Promise<T> {
    await this.ensureAttached();
    const res = await this.send<{
      result?: {
        type: string;
        subtype?: string;
        value?: T;
        description?: string;
        unserializableValue?: string;
      };
      exceptionDetails?: {
        text?: string;
        exception?: { description?: string; value?: unknown };
      };
    }>("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise,
      userGesture: true,
    });

    if (res.exceptionDetails) {
      const detail =
        res.exceptionDetails.exception?.description ??
        res.exceptionDetails.text ??
        "JavaScript evaluation error";
      throw new Error(detail);
    }

    if (!res.result) {
      return undefined as T;
    }

    if (res.result.value !== undefined) {
      return res.result.value;
    }

    if (res.result.unserializableValue !== undefined) {
      return res.result.unserializableValue as T;
    }

    if (res.result.type === "undefined") {
      return undefined as T;
    }

    return (res.result.description ?? `[${res.result.type}]`) as T;
  }

  public async click(options: {
    selector?: string;
    x?: number;
    y?: number;
    button?: "left" | "right" | "middle";
    clickCount?: number;
  }): Promise<{ x: number; y: number; tagName?: string }> {
    await this.ensureAttached();

    let x = options.x;
    let y = options.y;
    let tagName: string | undefined;

    if (options.selector) {
      const found = await this.evaluate<{
        ok: boolean;
        x?: number;
        y?: number;
        tagName?: string;
        error?: string;
      }>(`(() => {
        const el = document.querySelector(${JSON.stringify(options.selector)});
        if (!el) return { ok: false, error: "Elemen tidak ditemukan untuk selector: " + ${JSON.stringify(options.selector)} };
        el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) {
          return { ok: false, error: "Elemen ditemukan tetapi ukurannya 0x0 (tidak terlihat)." };
        }
        return {
          ok: true,
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          tagName: el.tagName.toLowerCase(),
        };
      })()`);

      if (!found?.ok || found.x === undefined || found.y === undefined) {
        throw new Error(found?.error ?? `Gagal menemukan elemen ${options.selector}`);
      }
      x = found.x;
      y = found.y;
      tagName = found.tagName;
    }

    if (x === undefined || y === undefined) {
      throw new Error("Harap berikan parameter 'selector' atau pasangan koordinat 'x' dan 'y'.");
    }

    const button = options.button ?? "left";
    const clickCount = options.clickCount ?? 1;

    await this.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      button: "none",
    });

    for (let i = 1; i <= clickCount; i++) {
      await this.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x,
        y,
        button,
        clickCount: i,
      });
      await this.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x,
        y,
        button,
        clickCount: i,
      });
    }

    return { x: Math.round(x), y: Math.round(y), tagName };
  }

  public async typeText(options: {
    selector?: string;
    text: string;
    clear?: boolean;
    pressEnter?: boolean;
  }): Promise<{ typedLength: number }> {
    await this.ensureAttached();

    if (options.selector) {
      const focusRes = await this.evaluate<{ ok: boolean; error?: string }>(`(() => {
        const el = document.querySelector(${JSON.stringify(options.selector)});
        if (!el) return { ok: false, error: "Elemen tidak ditemukan untuk selector: " + ${JSON.stringify(options.selector)} };
        el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        if (typeof el.focus === "function") el.focus();
        if (${Boolean(options.clear)}) {
          if ("value" in el) {
            const proto = Object.getPrototypeOf(el);
            const desc = Object.getOwnPropertyDescriptor(proto, "value");
            if (desc && desc.set) {
              desc.set.call(el, "");
            } else {
              el.value = "";
            }
            el.dispatchEvent(new Event("input", { bubbles: true }));
          } else if (el.isContentEditable) {
            el.textContent = "";
            el.dispatchEvent(new Event("input", { bubbles: true }));
          }
        }
        return { ok: true };
      })()`);

      if (!focusRes?.ok) {
        throw new Error(focusRes?.error ?? `Gagal memfokuskan elemen ${options.selector}`);
      }
    } else if (options.clear) {
      // Clear currently focused input via Select All + Backspace
      await this.pressKey("a", { ctrl: true });
      await this.pressKey("Backspace");
    }

    if (options.text.length > 0) {
      await this.send("Input.insertText", { text: options.text });
    }

    if (options.pressEnter) {
      await this.pressKey("Enter");
    }

    return { typedLength: options.text.length };
  }

  public async pressKey(key: string, modifiers: KeyModifiers = {}): Promise<void> {
    await this.ensureAttached();

    const modifierMask =
      (modifiers.alt ? 1 : 0) |
      (modifiers.ctrl ? 2 : 0) |
      (modifiers.meta ? 4 : 0) |
      (modifiers.shift ? 8 : 0);

    const spec: KeySpec =
      NAMED_KEYS[key] ??
      (key.length === 1
        ? {
            key,
            code: /^[a-zA-Z]$/.test(key)
              ? `Key${key.toUpperCase()}`
              : /^[0-9]$/.test(key)
                ? `Digit${key}`
                : "",
            windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0),
            text: modifierMask === 0 || modifierMask === 8 ? key : undefined,
          }
        : {
            key,
            code: key,
            windowsVirtualKeyCode: 0,
          });

    await this.send("Input.dispatchKeyEvent", {
      type: spec.text ? "keyDown" : "rawKeyDown",
      key: spec.key,
      code: spec.code,
      windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
      nativeVirtualKeyCode: spec.windowsVirtualKeyCode,
      text: spec.text,
      unmodifiedText: spec.text,
      modifiers: modifierMask,
    });

    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: spec.key,
      code: spec.code,
      windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
      nativeVirtualKeyCode: spec.windowsVirtualKeyCode,
      modifiers: modifierMask,
    });
  }

  public async scroll(options: {
    selector?: string;
    direction?: "up" | "down" | "left" | "right" | "top" | "bottom";
    amount?: number;
  }): Promise<{ scrollX: number; scrollY: number; scrollHeight: number }> {
    await this.ensureAttached();
    const amount = options.amount ?? 600;
    const direction = options.direction ?? "down";

    if (options.selector && !options.direction) {
      return this.evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(options.selector)});
        if (!el) throw new Error("Elemen tidak ditemukan untuk selector: " + ${JSON.stringify(options.selector)});
        el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        return {
          scrollX: Math.round(window.scrollX),
          scrollY: Math.round(window.scrollY),
          scrollHeight: document.documentElement.scrollHeight,
        };
      })()`);
    }

    return this.evaluate(`(() => {
      const target = ${options.selector ? `document.querySelector(${JSON.stringify(options.selector)})` : "null"};
      if (${Boolean(options.selector)} && !target) {
        throw new Error("Elemen tidak ditemukan untuk selector: " + ${JSON.stringify(options.selector ?? "")});
      }
      const dir = ${JSON.stringify(direction)};
      const amt = ${amount};

      if (target) {
        if (dir === "top") target.scrollTop = 0;
        else if (dir === "bottom") target.scrollTop = target.scrollHeight;
        else if (dir === "down") target.scrollBy(0, amt);
        else if (dir === "up") target.scrollBy(0, -amt);
        else if (dir === "right") target.scrollBy(amt, 0);
        else if (dir === "left") target.scrollBy(-amt, 0);
        return {
          scrollX: Math.round(target.scrollLeft),
          scrollY: Math.round(target.scrollTop),
          scrollHeight: target.scrollHeight,
        };
      } else {
        if (dir === "top") window.scrollTo(0, 0);
        else if (dir === "bottom") window.scrollTo(0, document.documentElement.scrollHeight);
        else if (dir === "down") window.scrollBy(0, amt);
        else if (dir === "up") window.scrollBy(0, -amt);
        else if (dir === "right") window.scrollBy(amt, 0);
        else if (dir === "left") window.scrollBy(-amt, 0);
        return {
          scrollX: Math.round(window.scrollX),
          scrollY: Math.round(window.scrollY),
          scrollHeight: document.documentElement.scrollHeight,
        };
      }
    })()`);
  }

  public async waitForSelector(
    selector: string,
    visible = false,
    timeoutMs = 10_000
  ): Promise<{ found: boolean; elapsedMs: number }> {
    await this.ensureAttached();
    const start = Date.now();

    while (Date.now() - start <= timeoutMs) {
      const matched = await this.evaluate<boolean>(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        if (!${Boolean(visible)}) return true;
        const style = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
      })()`);

      if (matched) {
        return { found: true, elapsedMs: Date.now() - start };
      }

      await new Promise((r) => setTimeout(r, 150));
    }

    throw new Error(
      `Timeout (${timeoutMs}ms) menunggu selector "${selector}"${visible ? " (visible)" : ""}.`
    );
  }

  public async getContent(options: {
    mode: "text" | "html" | "links" | "interactive";
    selector?: string;
    maxLength?: number;
  }): Promise<unknown> {
    await this.ensureAttached();
    const maxLength = options.maxLength ?? 50_000;
    const selectorJson = options.selector ? JSON.stringify(options.selector) : "null";

    if (options.mode === "text") {
      return this.evaluate(`(() => {
        const root = ${selectorJson} ? document.querySelector(${selectorJson}) : document.body;
        if (!root) throw new Error("Elemen tidak ditemukan.");
        const text = (root.innerText || root.textContent || "").trim();
        const truncated = text.length > ${maxLength};
        return {
          url: window.location.href,
          title: document.title,
          truncated,
          length: text.length,
          text: truncated ? text.slice(0, ${maxLength}) + "\\n...[truncated]" : text,
        };
      })()`);
    }

    if (options.mode === "html") {
      return this.evaluate(`(() => {
        const root = ${selectorJson} ? document.querySelector(${selectorJson}) : document.documentElement;
        if (!root) throw new Error("Elemen tidak ditemukan.");
        const html = root.outerHTML || "";
        const truncated = html.length > ${maxLength};
        return {
          url: window.location.href,
          title: document.title,
          truncated,
          length: html.length,
          html: truncated ? html.slice(0, ${maxLength}) + "\\n<!-- truncated -->" : html,
        };
      })()`);
    }

    if (options.mode === "links") {
      return this.evaluate(`(() => {
        const root = ${selectorJson} ? document.querySelector(${selectorJson}) : document;
        if (!root) throw new Error("Elemen tidak ditemukan.");
        const anchors = Array.from(root.querySelectorAll("a[href]")).slice(0, 200);
        return {
          url: window.location.href,
          title: document.title,
          count: anchors.length,
          links: anchors.map((a) => ({
            text: (a.innerText || a.getAttribute("aria-label") || "").trim().slice(0, 120),
            href: a.href,
          })),
        };
      })()`);
    }

    // interactive elements snapshot with CSS selectors
    return this.evaluate(`(() => {
      const root = ${selectorJson} ? document.querySelector(${selectorJson}) : document;
      if (!root) throw new Error("Elemen tidak ditemukan.");
      const nodes = Array.from(
        root.querySelectorAll('a[href], button, input, textarea, select, [role="button"], [role="link"], [contenteditable="true"]')
      );

      function buildSelector(el) {
        if (el.id) return "#" + CSS.escape(el.id);
        const name = el.getAttribute("name");
        if (name) return el.tagName.toLowerCase() + '[name="' + name.replace(/"/g, '\\\\"') + '"]';
        const aria = el.getAttribute("aria-label");
        if (aria) return el.tagName.toLowerCase() + '[aria-label="' + aria.replace(/"/g, '\\\\"') + '"]';
        const parts = [];
        let cur = el;
        while (cur && cur.nodeType === 1 && parts.length < 4) {
          let part = cur.tagName.toLowerCase();
          if (cur.id) {
            parts.unshift("#" + CSS.escape(cur.id));
            break;
          }
          const siblings = cur.parentElement
            ? Array.from(cur.parentElement.children).filter((c) => c.tagName === cur.tagName)
            : [];
          if (siblings.length > 1) {
            part += ":nth-of-type(" + (siblings.indexOf(cur) + 1) + ")";
          }
          parts.unshift(part);
          cur = cur.parentElement;
        }
        return parts.join(" > ");
      }

      const visible = [];
      for (const el of nodes) {
        if (visible.length >= 150) break;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        visible.push({
          tag: el.tagName.toLowerCase(),
          type: el.getAttribute("type") || undefined,
          text: (el.innerText || el.value || el.getAttribute("placeholder") || el.getAttribute("aria-label") || "").trim().slice(0, 100),
          href: el.tagName === "A" ? el.href : undefined,
          selector: buildSelector(el),
        });
      }
      return {
        url: window.location.href,
        title: document.title,
        count: visible.length,
        elements: visible,
      };
    })()`);
  }

  public async captureScreenshot(options: {
    format?: "png" | "jpeg";
    quality?: number;
    fullPage?: boolean;
    savePath?: string;
  }): Promise<{ data: string; mimeType: string; savedTo?: string }> {
    await this.ensureAttached();
    const format = options.format ?? "png";
    const params: Record<string, unknown> = {
      format,
      captureBeyondViewport: Boolean(options.fullPage),
    };

    if (format === "jpeg") {
      params.quality = options.quality ?? 85;
    }

    if (options.fullPage) {
      const metrics = await this.send<{
        cssContentSize?: { width: number; height: number };
        contentSize?: { width: number; height: number };
      }>("Page.getLayoutMetrics");
      const size = metrics.cssContentSize ?? metrics.contentSize;
      if (size && size.width > 0 && size.height > 0) {
        params.clip = {
          x: 0,
          y: 0,
          width: size.width,
          height: size.height,
          scale: 1,
        };
      }
    }

    const res = await this.send<{ data: string }>("Page.captureScreenshot", params);
    const mimeType = format === "jpeg" ? "image/jpeg" : "image/png";

    if (options.savePath) {
      await writeFile(options.savePath, Buffer.from(res.data, "base64"));
    }

    return {
      data: res.data,
      mimeType,
      savedTo: options.savePath,
    };
  }

  public getConsoleLogs(options: {
    level?: string;
    limit?: number;
    clear?: boolean;
  }): ConsoleEntry[] {
    let entries = this.consoleLogs;
    if (options.level) {
      entries = entries.filter((e) => e.level === options.level);
    }
    const limit = options.limit ?? 100;
    const result = entries.slice(-limit);
    if (options.clear) {
      this.consoleLogs = [];
    }
    return result;
  }

  public getNetworkRequests(options: {
    urlFilter?: string;
    statusFilter?: number;
    resourceType?: string;
    limit?: number;
    clear?: boolean;
  }): NetworkEntry[] {
    let entries = this.networkOrder
      .map((id) => this.networkMap.get(id))
      .filter((e): e is NetworkEntry => Boolean(e));

    if (options.urlFilter) {
      const needle = options.urlFilter.toLowerCase();
      entries = entries.filter((e) => e.url.toLowerCase().includes(needle));
    }
    if (options.statusFilter !== undefined) {
      entries = entries.filter((e) => e.status === options.statusFilter);
    }
    if (options.resourceType) {
      const rt = options.resourceType.toLowerCase();
      entries = entries.filter((e) => e.resourceType?.toLowerCase() === rt);
    }

    const limit = options.limit ?? 100;
    const result = entries.slice(-limit);
    if (options.clear) {
      this.networkMap.clear();
      this.networkOrder = [];
    }
    return result;
  }

  public async getNetworkResponseBody(
    requestId: string
  ): Promise<{ body: string; base64Encoded: boolean }> {
    await this.ensureAttached();
    return this.send<{ body: string; base64Encoded: boolean }>("Network.getResponseBody", {
      requestId,
    });
  }
}
