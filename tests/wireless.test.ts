import { describe, expect, test } from "bun:test";
import { VirtualWirelessHub } from "../src/wireless/hub";

describe("VirtualWirelessHub", () => {
  test("authenticates Wi-Fi against BenchNet, assigns LAN IPs, and routes cross-ESP32 HTTP requests", async () => {
    const hub = new VirtualWirelessHub();
    expect(hub.wifiConnect("esp1", "BenchNet", "wrong")).toBe("WL_CONNECT_FAILED");
    expect(hub.wifiConnect("esp1", "BenchNet", "12345678")).toBe("WL_CONNECTED");
    expect(hub.wifiConnect("esp2", "BenchNet", "12345678")).toBe("WL_CONNECTED");

    const ip1 = hub.getBoardWifi("esp1").localIP;
    expect(ip1).toBe("192.168.1.101");

    hub.registerRoute("esp1", "/led", (req) => ({
      status: 200,
      contentType: "text/plain",
      body: `state=${req.args["state"] ?? "none"}`,
    }));

    const res = await hub.httpClientRequest("esp2", "GET", `http://${ip1}/led?state=on`);
    expect(res.status).toBe(200);
    expect(res.body).toBe("state=on");

    hub.setMockEndpoint("http://api.local/ping", 200, '{"ok":true}');
    const mockRes = await hub.httpClientRequest("esp2", "GET", "http://api.local/ping");
    expect(mockRes.body).toBe('{"ok":true}');
  });

  test("buffers Classic BluetoothSerial RX/TX and triggers BLE GATT write callbacks and notifications", () => {
    const hub = new VirtualWirelessHub();
    hub.btBegin("esp1", "BenchESP32");
    hub.btSetPaired("esp1", true);
    hub.btSendToBoard("esp1", "LED ON\n");
    expect(hub.btAvailable("esp1")).toBeGreaterThan(0);
    expect(hub.btReadString("esp1", "\n")).toBe("LED ON");
    hub.btSendFromBoard("esp1", "OK\n");
    expect(hub.getSnapshot().boards["esp1"]?.btMessages.some((m) => m.direction === "tx" && m.text.includes("OK"))).toBe(true);

    let written = "";
    hub.bleInit("esp1", "BenchBLE");
    hub.bleCreateService("esp1", "180A");
    hub.bleCreateCharacteristic("esp1", "180A", "2A57", ["read", "write", "notify"]);
    hub.bleOnWrite("esp1", "2A57", (val) => { written = val; });
    hub.bleStartAdvertising("esp1");
    hub.bleSetValue("esp1", "2A57", "SERVO 90", true);
    expect(written).toBe("SERVO 90");
    hub.bleNotify("esp1", "2A57");
    expect(hub.getSnapshot().boards["esp1"]?.bleNotifications.length).toBe(1);
  });
});
