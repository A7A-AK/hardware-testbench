import { describe, expect, test } from "bun:test";
import { transpileIno } from "../src/runtime/transpiler";
import { SimulationRunner } from "../src/runtime/board-runtime";
import type { CircuitProject } from "../src/types/circuit";

describe("Arduino transpiler and SimulationRunner", () => {
  test("rejects Wi-Fi and Bluetooth includes on arduino-uno with a clear board error", () => {
    const res = transpileIno("#include <WiFi.h>\nvoid setup() { WiFi.begin(\"BenchNet\", \"12345678\"); }\nvoid loop() {}", "arduino-uno");
    expect(res.ok).toBe(false);
    expect(res.errors[0]?.message.toLowerCase()).toContain("arduino uno");
  });

  test("executes GPIO, Servo, Serial, and stops infinite while(true) loops cleanly without freezing", async () => {
    const project: CircuitProject = {
      version: 1,
      name: "InfiniteGuard",
      parts: [
        {
          id: "u1",
          type: "arduino-uno",
          label: "Uno",
          x: 0,
          z: 0,
          rotationY: 0,
          params: { usbPowered: true },
          sketch: `
            #include <Servo.h>
            Servo s;
            void setup() {
              Serial.begin(115200);
              pinMode(13, OUTPUT);
              s.attach(9);
              digitalWrite(13, HIGH);
              s.write(120);
              Serial.println("READY");
              while (true) {}
            }
            void loop() {}
          `,
        },
        { id: "sv1", type: "servo-sg90", label: "Servo", x: 5, z: 0, rotationY: 0, params: {}, sketch: "" },
      ],
      wires: [
        { id: "w1", from: "u1:5V", to: "sv1:VCC", color: "#ef4444" },
        { id: "w2", from: "u1:GND1", to: "sv1:GND", color: "#111827" },
        { id: "w3", from: "u1:D9", to: "sv1:SIG", color: "#eab308" },
      ],
    };
    const runner = new SimulationRunner();
    const startRes = runner.start(project);
    expect(startRes.ok).toBe(true);
    await new Promise((r) => setTimeout(r, 40));
    const snap = runner.getSnapshot();
    expect(snap.serialLogs.some((l) => l.text.includes("READY"))).toBe(true);
    expect(snap.servoAngles["sv1"]).toBe(120);
    const t0 = performance.now();
    runner.stop();
    expect(performance.now() - t0).toBeLessThan(50);
  });

  test("reads HC-SR04 pulseIn through 1k+2k voltage divider, DHT22, OLED framebuffer, and ESP32 Wi-Fi WebServer", async () => {
    const project: CircuitProject = {
      version: 1,
      name: "EspFull",
      parts: [
        {
          id: "e1",
          type: "esp32-devkit",
          label: "ESP32",
          x: 0,
          z: 0,
          rotationY: 0,
          params: { usbPowered: true },
          sketch: `
            #include <WiFi.h>
            #include <WebServer.h>
            #include <DHT.h>
            #include <Adafruit_SSD1306.h>
            DHT dht(4, DHT22);
            Adafruit_SSD1306 display(128, 64);
            WebServer server(80);
            void handlePing() { server.send(200, "text/plain", "PONG"); }
            void setup() {
              pinMode(5, OUTPUT);
              pinMode(19, INPUT);
              dht.begin();
              display.begin(SSD1306_SWITCHCAPVCC, 0x3C);
              display.clearDisplay();
              display.setCursor(0, 0);
              display.println("OK");
              display.display();
              WiFi.begin("BenchNet", "12345678");
              server.on("/ping", handlePing);
              server.begin();
              digitalWrite(5, HIGH);
              delayMicroseconds(10);
              digitalWrite(5, LOW);
              long dur = pulseIn(19, HIGH);
              Serial.println(dur);
              Serial.println(dht.readTemperature());
            }
            void loop() { server.handleClient(); delay(10); }
          `,
        },
        { id: "us", type: "hc-sr04", label: "HC-SR04", x: 5, z: 0, rotationY: 0, params: { distanceCm: 10 }, sketch: "" },
        { id: "r1", type: "resistor", label: "R1", x: 2, z: 2, rotationY: 0, params: { ohms: 1000 }, sketch: "" },
        { id: "r2", type: "resistor", label: "R2", x: 4, z: 2, rotationY: 0, params: { ohms: 2000 }, sketch: "" },
        { id: "dht", type: "dht22", label: "DHT22", x: 7, z: 0, rotationY: 0, params: { tempC: 24.5, humidity: 55 }, sketch: "" },
        { id: "oled", type: "oled-ssd1306", label: "OLED", x: 9, z: 0, rotationY: 0, params: {}, sketch: "" },
      ],
      wires: [
        { id: "w1", from: "e1:VIN", to: "us:VCC", color: "#ef4444" },
        { id: "w2", from: "e1:GND1", to: "us:GND", color: "#111827" },
        { id: "w3", from: "e1:GPIO5", to: "us:TRIG", color: "#3b82f6" },
        { id: "w4", from: "us:ECHO", to: "r1:A", color: "#eab308" },
        { id: "w5", from: "r1:B", to: "r2:A", color: "#22c55e" },
        { id: "w6", from: "r1:B", to: "e1:GPIO19", color: "#22c55e" },
        { id: "w7", from: "r2:B", to: "e1:GND1", color: "#111827" },
        { id: "w8", from: "e1:3V3", to: "dht:VCC", color: "#ef4444" },
        { id: "w9", from: "e1:GND1", to: "dht:GND", color: "#111827" },
        { id: "w10", from: "e1:GPIO4", to: "dht:DATA", color: "#22c55e" },
        { id: "w11", from: "e1:3V3", to: "oled:VCC", color: "#ef4444" },
        { id: "w12", from: "e1:GND1", to: "oled:GND", color: "#111827" },
        { id: "w13", from: "e1:GPIO21", to: "oled:SDA", color: "#3b82f6" },
        { id: "w14", from: "e1:GPIO22", to: "oled:SCL", color: "#a855f7" },
      ],
    };
    const runner = new SimulationRunner();
    expect(runner.start(project).ok).toBe(true);
    await new Promise((r) => setTimeout(r, 60));
    const snap = runner.getSnapshot();
    expect(snap.serialLogs.some((l) => l.text.trim() === "582")).toBe(true);
    expect(snap.serialLogs.some((l) => l.text.includes("24.5"))).toBe(true);
    expect(snap.oledBuffers["oled"]?.some((px) => px === 1)).toBe(true);
    const httpRes = await runner.getWirelessHub().dispatchHttpToBoard("e1", "GET", "/ping");
    expect(httpRes.status).toBe(200);
    expect(httpRes.body).toBe("PONG");
    runner.stop();
  });

  test("handles braceless while(true); loops, delay(60000) cancel < 50ms, unparenthesized casts, #define WiFi bypass guard, and tone() buzzer voltage", async () => {
    // 1. #define macro bypass on arduino-uno must still be blocked
    const macroBypass = transpileIno('#define NET WiFi\nvoid setup() { NET.begin("BenchNet", "12345678"); }\nvoid loop() {}', "arduino-uno");
    expect(macroBypass.ok).toBe(false);

    // 2. Braceless while(true); and unparenthesized (int)x / (float)x casts
    const bracelessProject: CircuitProject = {
      version: 1,
      name: "BracelessAndCasts",
      parts: [
        {
          id: "u1",
          type: "arduino-uno",
          label: "Uno",
          x: 0,
          z: 0,
          rotationY: 0,
          params: { usbPowered: true },
          sketch: `
            void setup() {
              float f = 3.9;
              int n = (int)f;
              float f2 = (float)n + 0.5;
              Serial.println(n);
              Serial.println(f2);
              while (true);
            }
            void loop() {}
          `,
        },
      ],
      wires: [],
    };
    const r1 = new SimulationRunner();
    expect(r1.start(bracelessProject).ok).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(r1.getSnapshot().serialLogs.some((l) => l.text.trim() === "3")).toBe(true);
    expect(r1.getSnapshot().serialLogs.some((l) => l.text.trim() === "3.5")).toBe(true);
    const t0 = performance.now();
    r1.stop();
    expect(performance.now() - t0).toBeLessThan(50);

    // 3. Long delay(60000) stops in < 50 ms and tone() on ESP32 buzzer emits no UNDER_VOLTAGE warning
    const toneProj: CircuitProject = {
      version: 1,
      name: "ToneAndDelay",
      parts: [
        {
          id: "e1",
          type: "esp32-devkit",
          label: "ESP32",
          x: 0,
          z: 0,
          rotationY: 0,
          params: { usbPowered: true },
          sketch: `
            void setup() {
              pinMode(18, OUTPUT);
              tone(18, 1800);
              delay(60000);
            }
            void loop() {}
          `,
        },
        { id: "b1", type: "buzzer", label: "Buzzer", x: 4, z: 0, rotationY: 0, params: {}, sketch: "" },
      ],
      wires: [
        { id: "w1", from: "e1:GPIO18", to: "b1:POS", color: "#f97316" },
        { id: "w2", from: "e1:GND1", to: "b1:NEG", color: "#262930" },
      ],
    };
    const r2 = new SimulationRunner();
    // Simulate React StrictMode mount -> dispose -> remount lifecycle
    r2.dispose();
    expect(r2.start(toneProj).ok).toBe(true);
    await new Promise((r) => setTimeout(r, 35));
    const snap = r2.getSnapshot();
    expect(snap.buzzerFreqHz["b1"]).toBe(1800);
    expect(snap.electrical.diagnostics.some((d) => d.code === "UNDER_VOLTAGE")).toBe(false);
    // Verify wireless hub listener is still alive after dispose -> start
    r2.getWirelessHub().wifiConnect("e1", "BenchNet", "12345678");
    expect(r2.getSnapshot().electrical.boardPower["e1"]?.radioCurrentMa).toBe(80);
    const t1 = performance.now();
    r2.stop();
    expect(performance.now() - t1).toBeLessThan(50);
  });

  test("supports live board reset via 3D Reset button, DC supply toggle, and serial TX activity tracking", async () => {
    const proj: CircuitProject = {
      version: 1,
      name: "ResetAndTx",
      parts: [
        {
          id: "u1",
          type: "arduino-uno",
          label: "Uno",
          x: 0,
          z: 0,
          rotationY: 0,
          params: { usbPowered: true },
          sketch: `
            void setup() {
              Serial.begin(115200);
              Serial.println("BOOT");
            }
            void loop() { delay(500); }
          `,
        },
        { id: "psu", type: "dc-supply", label: "PSU", x: 6, z: 0, rotationY: 0, params: { voltage: 5, maxCurrentMa: 1000, enabled: true }, sketch: "" },
      ],
      wires: [],
    };
    const runner = new SimulationRunner();
    expect(runner.start(proj).ok).toBe(true);
    await new Promise((r) => setTimeout(r, 40));
    const beforeBoots = runner.getSnapshot().serialLogs.filter((l) => l.text.trim() === "BOOT").length;
    expect(beforeBoots).toBe(1);
    expect(runner.getSnapshot().serialTxAtMs["u1"] ?? 0).toBeGreaterThan(0);

    // Click physical Reset button on Uno -> restarts sketch and logs BOOT a second time
    runner.resetBoard("u1");
    await new Promise((r) => setTimeout(r, 40));
    const afterBoots = runner.getSnapshot().serialLogs.filter((l) => l.text.trim() === "BOOT").length;
    expect(afterBoots).toBe(2);

    // Toggle DC supply power off live during simulation
    runner.setSupplyEnabled("psu", false);
    expect(runner.getSnapshot().electrical.componentStates["psu"]?.powered).toBe(false);
    runner.stop();
  });
});
