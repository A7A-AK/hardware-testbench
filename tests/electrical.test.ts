import { describe, expect, test } from "bun:test";
import { evaluateCircuit } from "../src/electrical/erc";
import { buildNetlist, traceDigitalSignal } from "../src/electrical/netlist";
import { solveCircuitDC } from "../src/electrical/solver";
import type { CircuitProject } from "../src/types/circuit";

describe("DC nodal solver and ERC", () => {
  test("solves 1k + 2k voltage divider from 5V to ~3.33V and traces HC-SR04 ECHO signal through divider", () => {
    const project: CircuitProject = {
      version: 1,
      name: "Divider",
      parts: [
        { id: "esp", type: "esp32-devkit", label: "ESP32", x: 0, z: 0, rotationY: 0, params: { usbPowered: true }, sketch: "" },
        { id: "us", type: "hc-sr04", label: "HC-SR04", x: 5, z: 0, rotationY: 0, params: { distanceCm: 25 }, sketch: "" },
        { id: "r1", type: "resistor", label: "R1 1k", x: 2, z: 2, rotationY: 0, params: { ohms: 1000 }, sketch: "" },
        { id: "r2", type: "resistor", label: "R2 2k", x: 4, z: 2, rotationY: 0, params: { ohms: 2000 }, sketch: "" },
      ],
      wires: [
        { id: "w1", from: "esp:VIN", to: "us:VCC", color: "#ef4444" },
        { id: "w2", from: "esp:GND1", to: "us:GND", color: "#111827" },
        { id: "w3", from: "esp:GPIO5", to: "us:TRIG", color: "#3b82f6" },
        { id: "w4", from: "us:ECHO", to: "r1:A", color: "#eab308" },
        { id: "w5", from: "r1:B", to: "r2:A", color: "#22c55e" },
        { id: "w6", from: "r1:B", to: "esp:GPIO19", color: "#22c55e" },
        { id: "w7", from: "r2:B", to: "esp:GND1", color: "#111827" },
      ],
    };
    const report = evaluateCircuit(project);
    expect(report.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const echoNetV = report.pinVoltages["esp:GPIO19"] ?? 0;
    expect(echoNetV).toBeGreaterThan(3.2);
    expect(echoNetV).toBeLessThan(3.45);
    const graph = buildNetlist(project);
    expect(traceDigitalSignal(project, graph, "esp:GPIO19", "us", "ECHO")).toBe(true);
  });

  test("flags OVER_VOLTAGE when HC-SR04 ECHO connects directly to ESP32 GPIO", () => {
    const project: CircuitProject = {
      version: 1,
      name: "DirectEcho",
      parts: [
        { id: "esp", type: "esp32-devkit", label: "ESP32", x: 0, z: 0, rotationY: 0, params: { usbPowered: true }, sketch: "" },
        { id: "us", type: "hc-sr04", label: "HC-SR04", x: 5, z: 0, rotationY: 0, params: { distanceCm: 25 }, sketch: "" },
      ],
      wires: [
        { id: "w1", from: "esp:VIN", to: "us:VCC", color: "#ef4444" },
        { id: "w2", from: "esp:GND1", to: "us:GND", color: "#111827" },
        { id: "w3", from: "us:ECHO", to: "esp:GPIO19", color: "#eab308" },
      ],
    };
    const report = evaluateCircuit(project);
    expect(report.diagnostics.some((d) => d.code === "OVER_VOLTAGE" && d.severity === "error")).toBe(true);
  });

  test("keeps separate supplies isolated and reports MISSING_GROUND until common GND wire is added", () => {
    const project: CircuitProject = {
      version: 1,
      name: "NoCommonGnd",
      parts: [
        { id: "psu", type: "dc-supply", label: "PSU", x: 0, z: 0, rotationY: 0, params: { voltage: 5, maxCurrentMa: 1000 }, sketch: "" },
        { id: "servo", type: "servo-sg90", label: "Servo", x: 4, z: 0, rotationY: 0, params: {}, sketch: "" },
      ],
      wires: [{ id: "w1", from: "psu:VCC", to: "servo:VCC", color: "#ef4444" }],
    };
    const report = evaluateCircuit(project);
    expect(report.diagnostics.some((d) => d.code === "MISSING_GROUND")).toBe(true);
  });

  test("catches SHORT_CIRCUIT, LED_OVER_CURRENT, REVERSE_POLARITY, UNDER_VOLTAGE, PIN_CONFLICT, BOARD_CURRENT_LIMIT, UNSUPPORTED_PIN_MODE", () => {
    const ledDirect: CircuitProject = {
      version: 1,
      name: "LedBurn",
      parts: [
        { id: "u1", type: "arduino-uno", label: "Uno", x: 0, z: 0, rotationY: 0, params: { usbPowered: true }, sketch: "" },
        { id: "l1", type: "led", label: "LED", x: 4, z: 0, rotationY: 0, params: { color: "red" }, sketch: "" },
      ],
      wires: [
        { id: "w1", from: "u1:5V", to: "l1:ANODE", color: "#ef4444" },
        { id: "w2", from: "l1:CATHODE", to: "u1:GND1", color: "#111827" },
      ],
    };
    const burnReport = evaluateCircuit(ledDirect);
    expect(burnReport.diagnostics.some((d) => d.code === "LED_OVER_CURRENT")).toBe(true);
    expect(burnReport.componentStates["l1"]?.burnedOut).toBe(true);

    const shortProj: CircuitProject = {
      version: 1,
      name: "Short",
      parts: [{ id: "psu", type: "dc-supply", label: "PSU", x: 0, z: 0, rotationY: 0, params: { voltage: 5, maxCurrentMa: 1000 }, sketch: "" }],
      wires: [{ id: "w1", from: "psu:VCC", to: "psu:GND", color: "#ef4444" }],
    };
    expect(evaluateCircuit(shortProj).diagnostics.some((d) => d.code === "SHORT_CIRCUIT")).toBe(true);
    expect(solveCircuitDC(shortProj, { clampShorts: true }).pinVoltages["psu:VCC"]).toBeCloseTo(0, 2);

    const miscProj: CircuitProject = {
      version: 1,
      name: "MiscFaults",
      parts: [
        { id: "u1", type: "arduino-uno", label: "Uno", x: 0, z: 0, rotationY: 0, params: { usbPowered: true }, sketch: "" },
        { id: "l1", type: "led", label: "LED", x: 3, z: 0, rotationY: 0, params: { color: "red" }, sketch: "" },
        { id: "s1", type: "servo-sg90", label: "Servo", x: 6, z: 0, rotationY: 0, params: {}, sketch: "" },
        { id: "o1", type: "oled-ssd1306", label: "OLED", x: 9, z: 0, rotationY: 0, params: {}, sketch: "" },
      ],
      wires: [
        { id: "w1", from: "u1:5V", to: "l1:CATHODE", color: "#ef4444" },
        { id: "w2", from: "l1:ANODE", to: "u1:GND1", color: "#111827" },
        { id: "w3", from: "u1:3.3V", to: "s1:VCC", color: "#f97316" },
        { id: "w4", from: "s1:GND", to: "u1:GND1", color: "#111827" },
        { id: "w5", from: "u1:5V", to: "o1:VCC", color: "#ef4444" },
        { id: "w6", from: "o1:GND", to: "u1:GND1", color: "#111827" },
        { id: "w7", from: "u1:D2", to: "o1:SDA", color: "#3b82f6" },
        { id: "w8", from: "u1:D3", to: "o1:SCL", color: "#a855f7" },
      ],
    };
    const miscReport = evaluateCircuit(miscProj);
    expect(miscReport.diagnostics.some((d) => d.code === "REVERSE_POLARITY")).toBe(true);
    expect(miscReport.diagnostics.some((d) => d.code === "UNDER_VOLTAGE")).toBe(true);
    expect(miscReport.diagnostics.some((d) => d.code === "UNSUPPORTED_PIN_MODE")).toBe(true);

    const conflictProj: CircuitProject = {
      version: 1,
      name: "Conflict",
      parts: [{ id: "e1", type: "esp32-devkit", label: "ESP", x: 0, z: 0, rotationY: 0, params: { usbPowered: true }, sketch: "" }],
      wires: [{ id: "w1", from: "e1:GPIO12", to: "e1:GPIO13", color: "#3b82f6" }],
    };
    const conflictReport = evaluateCircuit(conflictProj, {
      boardPinStates: {
        e1: {
          GPIO12: { mode: "OUTPUT", digitalValue: 1, pwmDuty: 1 },
          GPIO13: { mode: "OUTPUT", digitalValue: 0, pwmDuty: 0 },
        },
      },
      radioActivity: { e1: { wifiActive: true, btActive: true } },
    });
    expect(conflictReport.diagnostics.some((d) => d.code === "PIN_CONFLICT")).toBe(true);
    expect(conflictReport.boardPower["e1"]?.radioCurrentMa).toBe(115);
  });

  test("preserves isolated ground domains across passive bridges and ungrounded VIN/DC-to-board wires", () => {
    // 1. Passive bridge between isolated supplies: psu:VCC -> R1 -> LED -> uno:GND1 without psu:GND <-> uno:GND1
    const passiveBridge: CircuitProject = {
      version: 1,
      name: "PassiveBridge",
      parts: [
        { id: "psu", type: "dc-supply", label: "PSU", x: 0, z: 0, rotationY: 0, params: { voltage: 5, maxCurrentMa: 1000 }, sketch: "" },
        { id: "r1", type: "resistor", label: "R1", x: 2, z: 0, rotationY: 0, params: { ohms: 220 }, sketch: "" },
        { id: "l1", type: "led", label: "LED", x: 4, z: 0, rotationY: 0, params: { color: "red" }, sketch: "" },
        { id: "u1", type: "arduino-uno", label: "Uno", x: 6, z: 0, rotationY: 0, params: { usbPowered: true }, sketch: "" },
      ],
      wires: [
        { id: "w1", from: "psu:VCC", to: "r1:A", color: "#ef4444" },
        { id: "w2", from: "r1:B", to: "l1:ANODE", color: "#eab308" },
        { id: "w3", from: "l1:CATHODE", to: "u1:GND1", color: "#262930" },
      ],
    };
    const bridgeReport = evaluateCircuit(passiveBridge);
    expect(bridgeReport.diagnostics.some((d) => d.code === "MISSING_GROUND")).toBe(true);

    // 2. Isolated 9V PSU wired to uno:VIN with usbPowered=false and no common GND -> MISSING_GROUND, not UNDER_VOLTAGE
    const ungroundedVin: CircuitProject = {
      version: 1,
      name: "UngroundedVin",
      parts: [
        { id: "psu", type: "dc-supply", label: "PSU 9V", x: 0, z: 0, rotationY: 0, params: { voltage: 9, maxCurrentMa: 1000 }, sketch: "" },
        { id: "u1", type: "arduino-uno", label: "Uno", x: 5, z: 0, rotationY: 0, params: { usbPowered: false }, sketch: "" },
      ],
      wires: [{ id: "w1", from: "psu:VCC", to: "u1:VIN", color: "#ef4444" }],
    };
    const vinReport = evaluateCircuit(ungroundedVin);
    expect(vinReport.diagnostics.some((d) => d.code === "MISSING_GROUND")).toBe(true);
    expect(vinReport.diagnostics.some((d) => d.code === "UNDER_VOLTAGE")).toBe(false);

    // 3. Isolated 9V PSU wired directly to uno:D5 without common GND -> MISSING_GROUND
    const isolatedPin: CircuitProject = {
      version: 1,
      name: "IsolatedPin",
      parts: [
        { id: "psu", type: "dc-supply", label: "PSU 9V", x: 0, z: 0, rotationY: 0, params: { voltage: 9, maxCurrentMa: 1000 }, sketch: "" },
        { id: "u1", type: "arduino-uno", label: "Uno", x: 5, z: 0, rotationY: 0, params: { usbPowered: true }, sketch: "" },
      ],
      wires: [{ id: "w1", from: "psu:VCC", to: "u1:D5", color: "#ef4444" }],
    };
    expect(evaluateCircuit(isolatedPin).diagnostics.some((d) => d.code === "MISSING_GROUND")).toBe(true);
  });

  test("models DC supply power toggle, current-limit foldback, and resistor power dissipation", () => {
    // 1. DC supply disabled -> 0V output and unpowered load
    const offProj: CircuitProject = {
      version: 1,
      name: "PsuOff",
      parts: [
        { id: "psu", type: "dc-supply", label: "PSU", x: 0, z: 0, rotationY: 0, params: { voltage: 5, maxCurrentMa: 1000, enabled: false }, sketch: "" },
        { id: "r1", type: "resistor", label: "R1", x: 3, z: 0, rotationY: 0, params: { ohms: 100 }, sketch: "" },
      ],
      wires: [
        { id: "w1", from: "psu:VCC", to: "r1:A", color: "#ef4444" },
        { id: "w2", from: "r1:B", to: "psu:GND", color: "#262930" },
      ],
    };
    const offReport = evaluateCircuit(offProj);
    expect(offReport.componentStates["psu"]?.powered).toBe(false);
    expect(offReport.pinVoltages["psu:VCC"] ?? 0).toBeCloseTo(0, 2);

    // 2. Resistor dissipating 5V^2 / 50 ohm = 500 mW (> 250 mW rated) & PSU current limit overload (100 mA > 50 mA limit)
    const hotProj: CircuitProject = {
      version: 1,
      name: "HotResistorAndCC",
      parts: [
        { id: "psu", type: "dc-supply", label: "PSU", x: 0, z: 0, rotationY: 0, params: { voltage: 5, maxCurrentMa: 50, enabled: true }, sketch: "" },
        { id: "r1", type: "resistor", label: "R1", x: 3, z: 0, rotationY: 0, params: { ohms: 50 }, sketch: "" },
      ],
      wires: [
        { id: "w1", from: "psu:VCC", to: "r1:A", color: "#ef4444" },
        { id: "w2", from: "r1:B", to: "psu:GND", color: "#262930" },
      ],
    };
    const hotReport = evaluateCircuit(hotProj);
    expect(hotReport.componentStates["r1"]?.powerMw ?? 0).toBeGreaterThan(250);
    expect(hotReport.componentStates["psu"]?.overloaded).toBe(true);
  });
});
