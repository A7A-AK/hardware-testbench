import { describe, expect, test } from "bun:test";
import { CATALOG_LIST, getBreadboardInternalEdges, getPartDef, getPinDef } from "../src/catalog/parts";
import { parseProject, serializeProject } from "../src/catalog/serialize";

describe("catalog and serialization", () => {
  test("catalog defines all 13 starter parts with unique pin ids and ratings", () => {
    expect(CATALOG_LIST.length).toBe(13);
    const uno = getPartDef("arduino-uno");
    expect(uno.pins.some((p) => p.id === "D9" && p.capabilities.includes("pwm"))).toBe(true);
    expect(uno.pins.some((p) => p.id === "A4" && p.capabilities.includes("i2c-sda"))).toBe(true);
    const esp = getPartDef("esp32-devkit");
    expect(esp.logicVoltage).toBe(3.3);
    expect(getPinDef("esp32-devkit", "GPIO13")?.maxVoltage).toBeCloseTo(3.6, 2);
    expect(getPinDef("esp32-devkit", "GPIO34")?.capabilities).toContain("input-only");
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
