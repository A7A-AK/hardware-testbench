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

  test("flags BOARD_CURRENT_LIMIT when dc-motor-wheel is wired directly to Arduino GPIO", () => {
    const directMotor: CircuitProject = {
      version: 1,
      name: "DirectMotor",
      parts: [
        { id: "u1", type: "arduino-uno", label: "Uno", x: 0, z: 0, rotationY: 0, params: { usbPowered: true }, sketch: "" },
        { id: "m1", type: "dc-motor-wheel", label: "Motor 1", x: 5, z: 0, rotationY: 0, params: { resistanceOhms: 30, maxRpm: 200 }, sketch: "" },
      ],
      wires: [
        { id: "w1", from: "u1:D9", to: "m1:M+", color: "#3b82f6" },
        { id: "w2", from: "m1:M-", to: "u1:GND1", color: "#262930" },
      ],
    };
    const report = evaluateCircuit(directMotor, {
      boardPinStates: {
        u1: { D9: { mode: "OUTPUT", digitalValue: 1, pwmDuty: 1 } },
      },
    });
    expect(report.diagnostics.some((d) => d.code === "BOARD_CURRENT_LIMIT" && d.severity === "error")).toBe(true);
    expect(report.componentStates["m1"]?.currentMa ?? 0).toBeGreaterThan(100);
  });

  test("models L298N forward, reverse, PWM scaling, 5V regulator, ESP32 3.3V PWM, disabled jumper, and missing common GND", () => {
    const baseCar: CircuitProject = {
      version: 1,
      name: "L298NCar",
      parts: [
        { id: "u1", type: "arduino-uno", label: "Uno", x: 0, z: 0, rotationY: 0, params: { usbPowered: true }, sketch: "" },
        { id: "psu", type: "dc-supply", label: "9V Batt", x: -5, z: 0, rotationY: 0, params: { voltage: 9, maxCurrentMa: 2000, enabled: true }, sketch: "" },
        { id: "drv", type: "l298n-driver", label: "L298N", x: 5, z: 0, rotationY: 0, params: { enaJumper: true, enbJumper: true, reg5vEnabled: true }, sketch: "" },
        { id: "m1", type: "dc-motor-wheel", label: "Left Motor", x: 10, z: 0, rotationY: 0, params: { resistanceOhms: 30, maxRpm: 200 }, sketch: "" },
      ],
      wires: [
        { id: "w1", from: "psu:VCC", to: "drv:VS", color: "#ef4444" },
        { id: "w2", from: "psu:GND", to: "drv:GND", color: "#262930" },
        { id: "w3", from: "u1:GND1", to: "drv:GND", color: "#262930" },
        { id: "w4", from: "u1:D7", to: "drv:IN1", color: "#3b82f6" },
        { id: "w5", from: "u1:D8", to: "drv:IN2", color: "#22c55e" },
        { id: "w6", from: "drv:OUT1", to: "m1:M+", color: "#f97316" },
        { id: "w7", from: "drv:OUT2", to: "m1:M-", color: "#eab308" },
      ],
    };

    // 1. Forward with unwired ENA (jumper on): Vdrive = 9 - 1.4 = 7.6V, 5V reg = 5V, motor ~253mA
    const fwd = evaluateCircuit(baseCar, {
      boardPinStates: {
        u1: {
          D7: { mode: "OUTPUT", digitalValue: 1, pwmDuty: 1 },
          D8: { mode: "OUTPUT", digitalValue: 0, pwmDuty: 0 },
        },
      },
    });
    expect(fwd.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect((fwd.pinVoltages["drv:OUT1"] ?? 0) - (fwd.pinVoltages["drv:OUT2"] ?? 0)).toBeCloseTo(7.6, 1);
    expect(fwd.pinVoltages["drv:5V"] ?? 0).toBeCloseTo(5.0, 1);
    expect(fwd.componentStates["m1"]?.currentMa ?? 0).toBeCloseTo(253.3, 0);
    expect(fwd.componentStates["psu"]?.currentMa ?? 0).toBeGreaterThanOrEqual(250);

    // 2. Reverse at 50% PWM on ENA
    const pwmCar: CircuitProject = {
      ...baseCar,
      wires: [...baseCar.wires, { id: "w8", from: "u1:D5", to: "drv:ENA", color: "#a855f7" }],
    };
    const revHalf = evaluateCircuit(pwmCar, {
      boardPinStates: {
        u1: {
          D5: { mode: "OUTPUT", digitalValue: 1, pwmDuty: 0.5 },
          D7: { mode: "OUTPUT", digitalValue: 0, pwmDuty: 0 },
          D8: { mode: "OUTPUT", digitalValue: 1, pwmDuty: 1 },
        },
      },
    });
    expect((revHalf.pinVoltages["drv:OUT1"] ?? 0) - (revHalf.pinVoltages["drv:OUT2"] ?? 0)).toBeCloseTo(-3.8, 1);

    // 3. Coast (IN1=LOW, IN2=LOW)
    const coast = evaluateCircuit(baseCar, {
      boardPinStates: {
        u1: {
          D7: { mode: "OUTPUT", digitalValue: 0, pwmDuty: 0 },
          D8: { mode: "OUTPUT", digitalValue: 0, pwmDuty: 0 },
        },
      },
    });
    expect(coast.componentStates["m1"]?.currentMa ?? 0).toBe(0);

    // 4. Unwired ENA with enaJumper: false -> off
    const noJumper: CircuitProject = {
      ...baseCar,
      parts: baseCar.parts.map((p) => (p.id === "drv" ? { ...p, params: { ...p.params, enaJumper: false } } : p)),
    };
    const stopped = evaluateCircuit(noJumper, {
      boardPinStates: {
        u1: {
          D7: { mode: "OUTPUT", digitalValue: 1, pwmDuty: 1 },
          D8: { mode: "OUTPUT", digitalValue: 0, pwmDuty: 0 },
        },
      },
    });
    expect(stopped.componentStates["m1"]?.currentMa ?? 0).toBe(0);

    // 5. ESP32 3.3V GPIO PWM duty 1.0 on ENA -> full 7.6V (not 66%)
    const espCar: CircuitProject = {
      version: 1,
      name: "EspL298N",
      parts: [
        { id: "esp", type: "esp32-devkit", label: "ESP32", x: 0, z: 0, rotationY: 0, params: { usbPowered: true }, sketch: "" },
        { id: "psu", type: "dc-supply", label: "9V Batt", x: -5, z: 0, rotationY: 0, params: { voltage: 9, maxCurrentMa: 2000, enabled: true }, sketch: "" },
        { id: "drv", type: "l298n-driver", label: "L298N", x: 5, z: 0, rotationY: 0, params: { enaJumper: false, enbJumper: true, reg5vEnabled: true }, sketch: "" },
        { id: "m1", type: "dc-motor-wheel", label: "Motor", x: 10, z: 0, rotationY: 0, params: { resistanceOhms: 30, maxRpm: 200 }, sketch: "" },
      ],
      wires: [
        { id: "w1", from: "psu:VCC", to: "drv:VS", color: "#ef4444" },
        { id: "w2", from: "psu:GND", to: "drv:GND", color: "#262930" },
        { id: "w3", from: "esp:GND1", to: "drv:GND", color: "#262930" },
        { id: "w4", from: "esp:GPIO25", to: "drv:ENA", color: "#a855f7" },
        { id: "w5", from: "esp:GPIO26", to: "drv:IN1", color: "#3b82f6" },
        { id: "w6", from: "esp:GPIO27", to: "drv:IN2", color: "#22c55e" },
        { id: "w7", from: "drv:OUT1", to: "m1:M+", color: "#f97316" },
        { id: "w8", from: "drv:OUT2", to: "m1:M-", color: "#eab308" },
      ],
    };
    const espFwd = evaluateCircuit(espCar, {
      boardPinStates: {
        esp: {
          GPIO25: { mode: "OUTPUT", digitalValue: 1, pwmDuty: 1 },
          GPIO26: { mode: "OUTPUT", digitalValue: 1, pwmDuty: 1 },
          GPIO27: { mode: "OUTPUT", digitalValue: 0, pwmDuty: 0 },
        },
      },
    });
    expect((espFwd.pinVoltages["drv:OUT1"] ?? 0) - (espFwd.pinVoltages["drv:OUT2"] ?? 0)).toBeCloseTo(7.6, 1);

    // 6. Missing common GND between Uno and L298N -> motor stays off & reports MISSING_GROUND
    const noCommonGnd: CircuitProject = {
      ...baseCar,
      wires: baseCar.wires.filter((w) => w.id !== "w3"),
    };
    const ungrounded = evaluateCircuit(noCommonGnd, {
      boardPinStates: {
        u1: {
          D7: { mode: "OUTPUT", digitalValue: 1, pwmDuty: 1 },
          D8: { mode: "OUTPUT", digitalValue: 0, pwmDuty: 0 },
        },
      },
    });
    expect(ungrounded.componentStates["m1"]?.currentMa ?? 0).toBe(0);
    expect(ungrounded.diagnostics.some((d) => d.code === "MISSING_GROUND")).toBe(true);

    // 7. L298N onboard 5V regulator wired directly to ENA & IN1 (with jumper off) powers motor cleanly
    const selfRegCar: CircuitProject = {
      version: 1,
      name: "L298NSelf5V",
      parts: [
        { id: "psu", type: "dc-supply", label: "9V Batt", x: -5, z: 0, rotationY: 0, params: { voltage: 9, maxCurrentMa: 2000, enabled: true }, sketch: "" },
        { id: "drv", type: "l298n-driver", label: "L298N", x: 5, z: 0, rotationY: 0, params: { enaJumper: false, enbJumper: false, reg5vEnabled: true }, sketch: "" },
        { id: "m1", type: "dc-motor-wheel", label: "Motor", x: 10, z: 0, rotationY: 0, params: { resistanceOhms: 30, maxRpm: 200 }, sketch: "" },
      ],
      wires: [
        { id: "w1", from: "psu:VCC", to: "drv:VS", color: "#ef4444" },
        { id: "w2", from: "psu:GND", to: "drv:GND", color: "#262930" },
        { id: "w3", from: "drv:5V", to: "drv:ENA", color: "#ef4444" },
        { id: "w4", from: "drv:5V", to: "drv:IN1", color: "#3b82f6" },
        { id: "w5", from: "drv:GND", to: "drv:IN2", color: "#262930" },
        { id: "w6", from: "drv:OUT1", to: "m1:M+", color: "#f97316" },
        { id: "w7", from: "drv:OUT2", to: "m1:M-", color: "#eab308" },
      ],
    };
    const selfReg = evaluateCircuit(selfRegCar);
    expect(selfReg.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect((selfReg.pinVoltages["drv:OUT1"] ?? 0) - (selfReg.pinVoltages["drv:OUT2"] ?? 0)).toBeCloseTo(7.6, 1);
    expect(selfReg.componentStates["m1"]?.currentMa ?? 0).toBeGreaterThan(200);
  });

  test("validates MG996R, PCA9685 I2C pins, and 4-DOF arm voltage bounds", () => {
    const goodProj: CircuitProject = {
      version: 1,
      name: "ArmValid",
      parts: [
        { id: "u1", type: "arduino-uno", label: "Uno", x: 0, z: 0, rotationY: 0, params: { usbPowered: true }, sketch: "" },
        { id: "sv", type: "servo-mg996r", label: "MG996R", x: 4, z: 0, rotationY: 0, params: { angle: 90 }, sketch: "" },
        { id: "pca", type: "pca9685-driver", label: "PCA9685", x: 4, z: 4, rotationY: 0, params: { address: 64 }, sketch: "" },
        { id: "arm", type: "robot-arm-4dof", label: "Arm", x: 9, z: 4, rotationY: 0, params: { base: 90, shoulder: 90, elbow: 90, gripper: 45 }, sketch: "" },
      ],
      wires: [
        { id: "w1", from: "u1:5V", to: "sv:VCC", color: "#ef4444" },
        { id: "w2", from: "u1:GND1", to: "sv:GND", color: "#262930" },
        { id: "w3", from: "u1:5V", to: "pca:VCC", color: "#ef4444" },
        { id: "w4", from: "u1:GND1", to: "pca:GND", color: "#262930" },
        { id: "w5", from: "u1:A4", to: "pca:SDA", color: "#3b82f6" },
        { id: "w6", from: "u1:A5", to: "pca:SCL", color: "#a855f7" },
        { id: "w7", from: "u1:5V", to: "arm:VCC", color: "#ef4444" },
        { id: "w8", from: "u1:GND1", to: "arm:GND", color: "#262930" },
      ],
    };
    const okRep = evaluateCircuit(goodProj);
    expect(okRep.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(okRep.componentStates["sv"]?.powered).toBe(true);
    expect(okRep.componentStates["sv"]?.currentMa).toBe(180);
    expect(okRep.componentStates["pca"]?.powered).toBe(true);
    expect(okRep.componentStates["arm"]?.powered).toBe(true);
    expect(okRep.componentStates["arm"]?.currentMa).toBe(260);

    const badProj: CircuitProject = {
      ...goodProj,
      wires: [
        { id: "w1", from: "u1:5V", to: "pca:VCC", color: "#ef4444" },
        { id: "w2", from: "u1:GND1", to: "pca:GND", color: "#262930" },
        { id: "w3", from: "u1:D2", to: "pca:SDA", color: "#3b82f6" },
        { id: "w4", from: "u1:A5", to: "pca:SCL", color: "#a855f7" },
        { id: "w5", from: "u1:3.3V", to: "arm:VCC", color: "#f97316" },
        { id: "w6", from: "u1:GND1", to: "arm:GND", color: "#262930" },
      ],
    };
    const badRep = evaluateCircuit(badProj);
    expect(badRep.diagnostics.some((d) => d.code === "UNSUPPORTED_PIN_MODE")).toBe(true);
    expect(badRep.diagnostics.some((d) => d.code === "UNDER_VOLTAGE")).toBe(true);
  });
});
