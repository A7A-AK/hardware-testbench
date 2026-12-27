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
});
