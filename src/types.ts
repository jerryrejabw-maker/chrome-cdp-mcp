export interface ChromeVersion {
  Browser: string;
  "Protocol-Version": string;
  "User-Agent": string;
  "V8-Version"?: string;
  "WebKit-Version"?: string;
  webSocketDebuggerUrl?: string;
}

export interface ChromeTarget {
  id: string;
  type: string;
  title: string;
  url: string;
  description?: string;
  devtoolsFrontendUrl?: string;
  webSocketDebuggerUrl?: string;
  faviconUrl?: string;
}

export interface ConsoleEntry {
  id: number;
  timestamp: string;
  level: string;
  text: string;
  url?: string;
  lineNumber?: number;
  columnNumber?: number;
}

export interface NetworkEntry {
  requestId: string;
  url: string;
  method: string;
  resourceType?: string;
  status?: number;
  statusText?: string;
  mimeType?: string;
  failed?: boolean;
  errorText?: string;
  startTime: number;
  endTime?: number;
  durationMs?: number;
}

export interface CdpClientOptions {
  cdpUrl: string;
  defaultTimeoutMs?: number;
  maxConsoleEntries?: number;
  maxNetworkEntries?: number;
}

export interface KeyModifiers {
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  meta?: boolean;
}
