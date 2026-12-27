import type { RadioActivity } from "../types/circuit";

export interface VirtualAPConfig {
  ssid: string;
  password: string;
  rssi: number;
  online: boolean;
  openMode: boolean;
}

export interface MockHttpEndpoint {
  url: string;
  status: number;
  body: string;
}

export interface HttpRequestContext {
  method: string;
  path: string;
  uri: string;
  args: Record<string, string>;
  body: string;
}

export interface HttpResponse {
  status: number;
  contentType: string;
  body: string;
}

export type HttpRouteHandler = (req: HttpRequestContext) => HttpResponse | Promise<HttpResponse>;

export interface HttpLogEntry {
  id: number;
  timestampMs: number;
  direction: "inbound" | "outbound";
  fromBoardId?: string;
  toBoardId?: string;
  method: string;
  url: string;
  status: number;
  body: string;
}

export interface BluetoothMessage {
  id: number;
  timestampMs: number;
  direction: "rx" | "tx";
  text: string;
}

export interface BleCharState {
  serviceUuid: string;
  uuid: string;
  props: string[];
  value: string;
}

export interface BleNotificationEntry {
  id: number;
  timestampMs: number;
  charUuid: string;
  value: string;
}

export type WifiStatus = "WL_DISCONNECTED" | "WL_CONNECTED" | "WL_CONNECT_FAILED";
export type WifiMode = "OFF" | "WIFI_STA" | "WIFI_AP" | "WIFI_AP_STA";

export interface BoardWifiState {
  mode: WifiMode;
  status: WifiStatus;
  ssid: string;
  localIP: string;
  softApSsid: string;
  softAPIP: string;
  rssi: number;
  serverRunning: boolean;
  routes: string[];
}

export interface BoardWirelessSnapshot {
  boardId: string;
  wifi: BoardWifiState;
  btEnabled: boolean;
  btDeviceName: string;
  btPaired: boolean;
  btMessages: BluetoothMessage[];
  bleEnabled: boolean;
  bleDeviceName: string;
  bleAdvertising: boolean;
  bleCharacteristics: BleCharState[];
  bleNotifications: BleNotificationEntry[];
  wifiActive: boolean;
  btActive: boolean;
}

export interface WirelessHubSnapshot {
  ap: VirtualAPConfig;
  mockEndpoints: MockHttpEndpoint[];
  httpLogs: HttpLogEntry[];
  boards: Record<string, BoardWirelessSnapshot>;
}

interface InternalBoardState {
  boardId: string;
  wifi: BoardWifiState;
  routes: Map<string, HttpRouteHandler>;
  btEnabled: boolean;
  btDeviceName: string;
  btPaired: boolean;
  btRxBuffer: string;
  btMessages: BluetoothMessage[];
  bleEnabled: boolean;
  bleDeviceName: string;
  bleAdvertising: boolean;
  bleServices: Set<string>;
  bleChars: Map<string, BleCharState>;
  bleWriteCallbacks: Map<string, Array<(val: string) => void | Promise<void>>>;
  bleNotifications: BleNotificationEntry[];
}

export class VirtualWirelessHub {
  private ap: VirtualAPConfig = {
    ssid: "BenchNet",
    password: "12345678",
    rssi: -48,
    online: true,
    openMode: false,
  };
  private mockEndpoints = new Map<string, MockHttpEndpoint>([
    ["http://api.local/time", { url: "http://api.local/time", status: 200, body: '{"status":"ok","epoch":1735340000}' }],
    ["http://api.local/telemetry", { url: "http://api.local/telemetry", status: 200, body: '{"accepted":true}' }],
  ]);
  private boards = new Map<string, InternalBoardState>();
  private httpLogs: HttpLogEntry[] = [];
  private nextIpOctet = 101;
  private assignedIps = new Map<string, string>();
  private nextLogId = 1;
  private listeners = new Set<() => void>();

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(): void {
    for (const cb of this.listeners) cb();
  }

  reset(): void {
    this.boards.clear();
    this.httpLogs = [];
    this.nextIpOctet = 101;
    this.assignedIps.clear();
    this.emit();
  }

  private ensureBoard(boardId: string): InternalBoardState {
    let b = this.boards.get(boardId);
    if (!b) {
      b = {
        boardId,
        wifi: {
          mode: "OFF",
          status: "WL_DISCONNECTED",
          ssid: "",
          localIP: "0.0.0.0",
          softApSsid: "",
          softAPIP: "0.0.0.0",
          rssi: 0,
          serverRunning: false,
          routes: [],
        },
        routes: new Map(),
        btEnabled: false,
        btDeviceName: "",
        btPaired: false,
        btRxBuffer: "",
        btMessages: [],
        bleEnabled: false,
        bleDeviceName: "",
        bleAdvertising: false,
        bleServices: new Set(),
        bleChars: new Map(),
        bleWriteCallbacks: new Map(),
        bleNotifications: [],
      };
      this.boards.set(boardId, b);
    }
    return b;
  }

  setApConfig(cfg: Partial<VirtualAPConfig>): void {
    this.ap = { ...this.ap, ...cfg };
    if (!this.ap.online) {
      for (const b of this.boards.values()) {
        if (b.wifi.status === "WL_CONNECTED") {
          b.wifi.status = "WL_DISCONNECTED";
          b.wifi.localIP = "0.0.0.0";
          b.wifi.rssi = 0;
        }
      }
    }
    this.emit();
  }

  setMockEndpoint(url: string, status: number, body: string): void {
    const trimmed = url.trim();
    if (!trimmed) return;
    this.mockEndpoints.set(trimmed, { url: trimmed, status, body });
    this.emit();
  }

  removeMockEndpoint(url: string): void {
    this.mockEndpoints.delete(url);
    this.emit();
  }

  // --- Wi-Fi ---

  wifiSetMode(boardId: string, mode: WifiMode): void {
    const b = this.ensureBoard(boardId);
    b.wifi.mode = mode;
    this.emit();
  }

  wifiConnect(boardId: string, ssid: string, password: string): WifiStatus {
    const b = this.ensureBoard(boardId);
    if (b.wifi.mode === "OFF") b.wifi.mode = "WIFI_STA";
    if (!this.ap.online) {
      b.wifi.status = "WL_CONNECT_FAILED";
      b.wifi.localIP = "0.0.0.0";
      b.wifi.rssi = 0;
      this.emit();
      return b.wifi.status;
    }

    const authOk =
      this.ap.openMode || (ssid === this.ap.ssid && password === this.ap.password);
    if (!authOk) {
      b.wifi.status = "WL_CONNECT_FAILED";
      b.wifi.localIP = "0.0.0.0";
      b.wifi.rssi = 0;
      this.emit();
      return b.wifi.status;
    }

    let ip = this.assignedIps.get(boardId);
    if (!ip) {
      ip = `192.168.1.${this.nextIpOctet++}`;
      this.assignedIps.set(boardId, ip);
    }
    b.wifi.status = "WL_CONNECTED";
    b.wifi.ssid = ssid;
    b.wifi.localIP = ip;
    b.wifi.rssi = this.ap.rssi;
    this.emit();
    return b.wifi.status;
  }

  wifiSoftAp(boardId: string, ssid: string, _password = ""): boolean {
    const b = this.ensureBoard(boardId);
    b.wifi.mode = b.wifi.mode === "WIFI_STA" ? "WIFI_AP_STA" : "WIFI_AP";
    b.wifi.softApSsid = ssid;
    b.wifi.softAPIP = "192.168.4.1";
    this.emit();
    return true;
  }

  wifiDisconnect(boardId: string): void {
    const b = this.ensureBoard(boardId);
    b.wifi.status = "WL_DISCONNECTED";
    b.wifi.localIP = "0.0.0.0";
    b.wifi.rssi = 0;
    this.emit();
  }

  wifiScan(): Array<{ ssid: string; rssi: number }> {
    const list: Array<{ ssid: string; rssi: number }> = [];
    if (this.ap.online) {
      list.push({ ssid: this.ap.ssid, rssi: this.ap.rssi });
    }
    for (const b of this.boards.values()) {
      if (b.wifi.softApSsid) {
        list.push({ ssid: b.wifi.softApSsid, rssi: -42 });
      }
    }
    return list;
  }

  getBoardWifi(boardId: string): BoardWifiState {
    return { ...this.ensureBoard(boardId).wifi };
  }

  // --- WebServer & HTTPClient ---

  registerRoute(boardId: string, path: string, handler: HttpRouteHandler): void {
    const b = this.ensureBoard(boardId);
    const normalized = path.startsWith("/") ? path : `/${path}`;
    b.routes.set(normalized, handler);
    b.wifi.routes = Array.from(b.routes.keys());
    this.emit();
  }

  startWebServer(boardId: string): void {
    const b = this.ensureBoard(boardId);
    b.wifi.serverRunning = true;
    this.emit();
  }

  async dispatchHttpToBoard(
    boardId: string,
    method: string,
    pathWithQuery: string,
    body = "",
    fromBoardId?: string
  ): Promise<HttpResponse> {
    const b = this.ensureBoard(boardId);
    const normalized = pathWithQuery.startsWith("/") ? pathWithQuery : `/${pathWithQuery}`;
    const qIdx = normalized.indexOf("?");
    const path = qIdx >= 0 ? normalized.slice(0, qIdx) : normalized;
    const queryStr = qIdx >= 0 ? normalized.slice(qIdx + 1) : "";
    const args: Record<string, string> = {};
    if (queryStr) {
      const sp = new URLSearchParams(queryStr);
      sp.forEach((v, k) => {
        args[k] = v;
      });
    }

    const handler = b.routes.get(path);
    let response: HttpResponse;
    if (!handler) {
      response = { status: 404, contentType: "text/plain", body: `Not found: ${path}` };
    } else {
      try {
        response = await handler({
          method: method.toUpperCase(),
          path,
          uri: normalized,
          args,
          body,
        });
      } catch (err) {
        response = {
          status: 500,
          contentType: "text/plain",
          body: err instanceof Error ? err.message : "Handler error",
        };
      }
    }

    this.pushHttpLog({
      direction: fromBoardId ? "outbound" : "inbound",
      fromBoardId,
      toBoardId: boardId,
      method: method.toUpperCase(),
      url: b.wifi.localIP !== "0.0.0.0" ? `http://${b.wifi.localIP}${normalized}` : normalized,
      status: response.status,
      body: response.body,
    });
    return response;
  }

  async httpClientRequest(
    fromBoardId: string,
    method: string,
    url: string,
    body = ""
  ): Promise<HttpResponse> {
    const upper = method.toUpperCase();
    // 1. Check virtual LAN board IPs
    try {
      const parsed = new URL(url);
      for (const target of this.boards.values()) {
        if (
          (target.wifi.localIP !== "0.0.0.0" && target.wifi.localIP === parsed.hostname) ||
          (target.wifi.softAPIP !== "0.0.0.0" && target.wifi.softAPIP === parsed.hostname)
        ) {
          return await this.dispatchHttpToBoard(
            target.boardId,
            upper,
            `${parsed.pathname}${parsed.search}`,
            body,
            fromBoardId
          );
        }
      }
    } catch {
      // Fall through to mock lookup
    }

    // 2. Check configured mock endpoints
    const mock = this.mockEndpoints.get(url);
    if (mock) {
      const res: HttpResponse = {
        status: mock.status,
        contentType: "application/json",
        body: mock.body,
      };
      this.pushHttpLog({
        direction: "outbound",
        fromBoardId,
        method: upper,
        url,
        status: res.status,
        body: res.body,
      });
      return res;
    }

    const fail: HttpResponse = { status: -1, contentType: "text/plain", body: "Connection refused (no matching virtual host or mock endpoint)" };
    this.pushHttpLog({
      direction: "outbound",
      fromBoardId,
      method: upper,
      url,
      status: fail.status,
      body: fail.body,
    });
    return fail;
  }

  private pushHttpLog(entry: Omit<HttpLogEntry, "id" | "timestampMs">): void {
    this.httpLogs.push({
      id: this.nextLogId++,
      timestampMs: Date.now(),
      ...entry,
    });
    if (this.httpLogs.length > 80) {
      this.httpLogs = this.httpLogs.slice(-80);
    }
    this.emit();
  }

  // --- Classic BluetoothSerial ---

  btBegin(boardId: string, deviceName = "ESP32_BT"): boolean {
    const b = this.ensureBoard(boardId);
    b.btEnabled = true;
    b.btDeviceName = deviceName || "ESP32_BT";
    this.emit();
    return true;
  }

  btEnd(boardId: string): void {
    const b = this.ensureBoard(boardId);
    b.btEnabled = false;
    b.btPaired = false;
    b.btRxBuffer = "";
    this.emit();
  }

  btSetPaired(boardId: string, paired: boolean): void {
    const b = this.ensureBoard(boardId);
    b.btPaired = paired;
    this.emit();
  }

  btHasClient(boardId: string): boolean {
    return this.ensureBoard(boardId).btPaired;
  }

  btSendToBoard(boardId: string, text: string): void {
    const b = this.ensureBoard(boardId);
    b.btPaired = true;
    b.btRxBuffer += text;
    b.btMessages.push({
      id: this.nextLogId++,
      timestampMs: Date.now(),
      direction: "rx",
      text: text.replace(/\r?\n$/, ""),
    });
    if (b.btMessages.length > 100) b.btMessages = b.btMessages.slice(-100);
    this.emit();
  }

  btSendFromBoard(boardId: string, text: string): void {
    const b = this.ensureBoard(boardId);
    b.btMessages.push({
      id: this.nextLogId++,
      timestampMs: Date.now(),
      direction: "tx",
      text: text.replace(/\r?\n$/, ""),
    });
    if (b.btMessages.length > 100) b.btMessages = b.btMessages.slice(-100);
    this.emit();
  }

  btAvailable(boardId: string): number {
    return this.ensureBoard(boardId).btRxBuffer.length;
  }

  btReadChar(boardId: string): number {
    const b = this.ensureBoard(boardId);
    if (b.btRxBuffer.length === 0) return -1;
    const code = b.btRxBuffer.charCodeAt(0);
    b.btRxBuffer = b.btRxBuffer.slice(1);
    return code;
  }

  btReadString(boardId: string, terminator?: string): string {
    const b = this.ensureBoard(boardId);
    if (b.btRxBuffer.length === 0) return "";
    if (!terminator) {
      const out = b.btRxBuffer;
      b.btRxBuffer = "";
      return out;
    }
    const idx = b.btRxBuffer.indexOf(terminator);
    if (idx < 0) {
      const out = b.btRxBuffer;
      b.btRxBuffer = "";
      return out.trim();
    }
    const out = b.btRxBuffer.slice(0, idx);
    b.btRxBuffer = b.btRxBuffer.slice(idx + terminator.length);
    return out.replace(/\r$/, "");
  }

  // --- BLE GATT ---

  bleInit(boardId: string, deviceName = "ESP32_BLE"): void {
    const b = this.ensureBoard(boardId);
    b.bleEnabled = true;
    b.bleDeviceName = deviceName || "ESP32_BLE";
    this.emit();
  }

  bleCreateService(boardId: string, serviceUuid: string): void {
    const b = this.ensureBoard(boardId);
    b.bleServices.add(serviceUuid);
    this.emit();
  }

  bleCreateCharacteristic(
    boardId: string,
    serviceUuid: string,
    charUuid: string,
    props: string[] = ["read", "write", "notify"]
  ): void {
    const b = this.ensureBoard(boardId);
    b.bleServices.add(serviceUuid);
    b.bleChars.set(charUuid, {
      serviceUuid,
      uuid: charUuid,
      props,
      value: "",
    });
    this.emit();
  }

  bleSetValue(boardId: string, charUuid: string, value: string, fromExternal = false): void {
    const b = this.ensureBoard(boardId);
    const ch = b.bleChars.get(charUuid);
    if (!ch) return;
    ch.value = value;
    if (fromExternal) {
      const cbs = b.bleWriteCallbacks.get(charUuid) ?? [];
      for (const cb of cbs) {
        Promise.resolve(cb(value)).catch(() => {
          // Swallow callback errors so external BLE writes never trigger unhandled rejections
        });
      }
    }
    this.emit();
  }

  bleGetValue(boardId: string, charUuid: string): string {
    return this.ensureBoard(boardId).bleChars.get(charUuid)?.value ?? "";
  }

  bleNotify(boardId: string, charUuid: string): void {
    const b = this.ensureBoard(boardId);
    const ch = b.bleChars.get(charUuid);
    if (!ch) return;
    b.bleNotifications.push({
      id: this.nextLogId++,
      timestampMs: Date.now(),
      charUuid,
      value: ch.value,
    });
    if (b.bleNotifications.length > 60) {
      b.bleNotifications = b.bleNotifications.slice(-60);
    }
    this.emit();
  }

  bleOnWrite(boardId: string, charUuid: string, cb: (val: string) => void | Promise<void>): void {
    const b = this.ensureBoard(boardId);
    if (!b.bleWriteCallbacks.has(charUuid)) b.bleWriteCallbacks.set(charUuid, []);
    b.bleWriteCallbacks.get(charUuid)!.push(cb);
  }

  bleStartAdvertising(boardId: string): void {
    const b = this.ensureBoard(boardId);
    b.bleEnabled = true;
    b.bleAdvertising = true;
    this.emit();
  }

  getRadioActivity(): Record<string, RadioActivity> {
    const res: Record<string, RadioActivity> = {};
    for (const [boardId, b] of this.boards.entries()) {
      const wifiActive =
        b.wifi.status === "WL_CONNECTED" ||
        b.wifi.mode === "WIFI_AP" ||
        b.wifi.mode === "WIFI_AP_STA";
      const btActive = b.btEnabled || b.bleEnabled;
      res[boardId] = { wifiActive, btActive };
    }
    return res;
  }

  getSnapshot(): WirelessHubSnapshot {
    const boards: Record<string, BoardWirelessSnapshot> = {};
    for (const [boardId, b] of this.boards.entries()) {
      const wifiActive =
        b.wifi.status === "WL_CONNECTED" ||
        b.wifi.mode === "WIFI_AP" ||
        b.wifi.mode === "WIFI_AP_STA";
      const btActive = b.btEnabled || b.bleEnabled;
      boards[boardId] = {
        boardId,
        wifi: { ...b.wifi, routes: [...b.wifi.routes] },
        btEnabled: b.btEnabled,
        btDeviceName: b.btDeviceName,
        btPaired: b.btPaired,
        btMessages: [...b.btMessages],
        bleEnabled: b.bleEnabled,
        bleDeviceName: b.bleDeviceName,
        bleAdvertising: b.bleAdvertising,
        bleCharacteristics: Array.from(b.bleChars.values()).map((c) => ({ ...c, props: [...c.props] })),
        bleNotifications: [...b.bleNotifications],
        wifiActive,
        btActive,
      };
    }

    return {
      ap: { ...this.ap },
      mockEndpoints: Array.from(this.mockEndpoints.values()),
      httpLogs: [...this.httpLogs],
      boards,
    };
  }
}
