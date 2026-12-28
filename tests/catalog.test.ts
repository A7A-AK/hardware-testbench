import { describe, expect, test } from "bun:test";
import { CATALOG_LIST, getBreadboardInternalEdges, getPartDef, getPinDef, pinKey } from "../src/catalog/parts";
import { parseProject, serializeProject } from "../src/catalog/serialize";
import { buildNetlist } from "../src/electrical/netlist";
import type { CircuitProject } from "../src/types/circuit";

describe("catalog and serialization", () => {
  test("catalog defines all 18 parts with unique pin ids and ratings", () => {
    expect(CATALOG_LIST.length).toBe(18);
    const uno = getPartDef("arduino-uno");
    expect(uno.pins.some((p) => p.id === "D9" && p.capabilities.includes("pwm"))).toBe(true);
    expect(uno.pins.some((p) => p.id === "A4" && p.capabilities.includes("i2c-sda"))).toBe(true);
    const esp = getPartDef("esp32-devkit");
    expect(esp.logicVoltage).toBe(3.3);
    expect(getPinDef("esp32-devkit", "GPIO13")?.maxVoltage).toBeCloseTo(3.6, 2);
    expect(getPinDef("esp32-devkit", "GPIO34")?.capabilities).toContain("input-only");

    // 5 new motor, driver, servo, and robotic arm parts
    const motor = getPartDef("dc-motor-wheel");
    expect(motor.pins.map((p) => p.id)).toEqual(["M+", "M-"]);

    const l298n = getPartDef("l298n-driver");
    expect(l298n.pins.map((p) => p.id)).toEqual([
      "VS", "GND", "5V", "ENA", "IN1", "IN2", "IN3", "IN4", "ENB", "OUT1", "OUT2", "OUT3", "OUT4",
    ]);
    expect(getPinDef("l298n-driver", "VS")?.minVoltage).toBeCloseTo(5.0, 2);
    expect(getPinDef("l298n-driver", "VS")?.maxVoltage).toBeCloseTo(35.0, 2);

    const mg996r = getPartDef("servo-mg996r");
    expect(mg996r.pins.map((p) => p.id)).toEqual(["GND", "VCC", "SIG"]);
    expect(getPinDef("servo-mg996r", "VCC")?.minVoltage).toBeCloseTo(4.8, 2);
    expect(getPinDef("servo-mg996r", "VCC")?.maxVoltage).toBeCloseTo(7.2, 2);

    const pca = getPartDef("pca9685-driver");
    expect(pca.pins.map((p) => p.id)).toEqual([
      "GND", "VCC", "SCL", "SDA", "V+", "GND_V", "CH0", "CH1", "CH2", "CH3", "CH4", "CH5",
    ]);

    const arm = getPartDef("robot-arm-4dof");
    expect(arm.pins.map((p) => p.id)).toEqual(["GND", "VCC", "BASE", "SHOULDER", "ELBOW", "GRIPPER"]);
  });

  test("pca9685-driver internally bonds GND and GND_V in buildNetlist and serializes all 5 new parts", () => {
    const project: CircuitProject = {
      version: 1,
      name: "Motors and Arm",
      parts: [
        { id: "m1", type: "dc-motor-wheel" as const, label: "Motor 1", x: 0, z: 0, rotationY: 0, params: { resistanceOhms: 30, maxRpm: 200 }, sketch: "" },
        { id: "drv1", type: "l298n-driver" as const, label: "L298N 1", x: 4, z: 0, rotationY: 0, params: { enaJumper: true, enbJumper: true, reg5vEnabled: true }, sketch: "" },
        { id: "sv1", type: "servo-mg996r" as const, label: "MG996R 1", x: 8, z: 0, rotationY: 0, params: { angle: 90 }, sketch: "" },
        { id: "pca1", type: "pca9685-driver" as const, label: "PCA9685 1", x: 0, z: 5, rotationY: 0, params: { address: 64 }, sketch: "" },
        { id: "arm1", type: "robot-arm-4dof" as const, label: "Arm 1", x: 6, z: 5, rotationY: 0, params: { base: 90, shoulder: 90, elbow: 90, gripper: 45 }, sketch: "" },
      ],
      wires: [
        { id: "w1", from: "drv1:OUT1", to: "m1:M+", color: "#3b82f6" },
        { id: "w2", from: "pca1:CH0", to: "arm1:BASE", color: "#22c55e" },
      ],
    };

    const parsed = parseProject(serializeProject(project));
    expect(parsed.ok).toBe(true);

    const badPin = parseProject(JSON.stringify({
      ...project,
      wires: [{ id: "wbad", from: "pca1:CH0", to: "arm1:WRIST", color: "#ef4444" }],
    }));
    expect(badPin.ok).toBe(false);

    const graph = buildNetlist(project);
    expect(graph.pinToNet.get(pinKey("pca1", "GND"))).toBe(graph.pinToNet.get(pinKey("pca1", "GND_V")));
  });

  test("breadboard edges link a-e columns, f-j columns, and power rails without bridging center trench", () => {
    const edges = getBreadboardInternalEdges("bb1");
    const pairs = new Set(edges.map(([a, b]) => `${a}<->${b}`));
    expect(pairs.has("bb1:a1<->bb1:b1")).toBe(true);
    expect(pairs.has("bb1:e1<->bb1:f1")).toBe(false);
    expect(pairs.has("bb1:top+1<->bb1:top+2")).toBe(true);
  });

  test("parseProject round-trips valid projects and rejects malformed or dangling wires", () => {
    const valid = {
      version: 1 as const,
      name: "Test",
      parts: [{ id: "u1", type: "arduino-uno" as const, label: "Uno 1", x: 0, z: 0, rotationY: 0, params: { usbPowered: true }, sketch: "" }],
      wires: [],
    };
    const parsed = parseProject(serializeProject(valid));
    expect(parsed.ok).toBe(true);

    const badJson = parseProject("{not json");
    expect(badJson.ok).toBe(false);

    const dangling = parseProject(JSON.stringify({
      ...valid,
      wires: [{ id: "w1", from: "u1:D13", to: "missing:ANODE", color: "#ff3b30" }],
    }));
    expect(dangling.ok).toBe(false);

    const protoType = parseProject(JSON.stringify({
      ...valid,
      parts: [{ id: "p1", type: "toString", label: "Bad", x: 0, z: 0, rotationY: 0, params: {}, sketch: "" }],
    }));
    expect(protoType.ok).toBe(false);

    const colonId = parseProject(JSON.stringify({
      ...valid,
      parts: [{ id: "bad:id", type: "arduino-uno", label: "Bad", x: 0, z: 0, rotationY: 0, params: {}, sketch: "" }],
    }));
    expect(colonId.ok).toBe(false);
  });
});
