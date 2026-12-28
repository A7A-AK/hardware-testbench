import { describe, expect, test } from "bun:test";
import { evaluateCircuit } from "../src/electrical/erc";
import { getPresetById, PRESETS } from "../src/examples/presets";
import { parseProject, serializeProject } from "../src/catalog/serialize";
import { SimulationRunner } from "../src/runtime/board-runtime";

describe("built-in presets", () => {
  test("all 6 presets serialize cleanly and match expected static ERC error profiles", () => {
    expect(PRESETS.length).toBe(6);
    for (const preset of PRESETS) {
      const proj = getPresetById(preset.id);
      expect(parseProject(serializeProject(proj)).ok).toBe(true);
    }
    expect(evaluateCircuit(getPresetById("uno-servo-led")).diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(evaluateCircuit(getPresetById("esp32-sensor-monitor")).diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(evaluateCircuit(getPresetById("esp32-wireless-remote")).diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(evaluateCircuit(getPresetById("uno-robot-car")).diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(evaluateCircuit(getPresetById("uno-robot-arm")).diagnostics.filter((d) => d.severity === "error")).toEqual([]);

    const faultCodes = new Set(evaluateCircuit(getPresetById("wiring-fault-demo")).diagnostics.map((d) => d.code));
    expect(faultCodes.has("OVER_VOLTAGE")).toBe(true);
    expect(faultCodes.has("LED_OVER_CURRENT")).toBe(true);
    expect(faultCodes.has("SHORT_CIRCUIT")).toBe(true);
  });

  test("uno-robot-car drives both geared wheel motors through L298N and uno-robot-arm articulates via PCA9685", async () => {
    const carRunner = new SimulationRunner();
    expect(carRunner.start(getPresetById("uno-robot-car")).ok).toBe(true);
    await new Promise((r) => setTimeout(r, 80));
    const carSnap = carRunner.getSnapshot();
    expect(carSnap.motorSpeeds["motorL"] ?? 0).toBeGreaterThan(100);
    expect(carSnap.motorSpeeds["motorR"] ?? 0).toBeGreaterThan(100);
    expect(carSnap.boardStatus["uno1"]?.errors).toEqual([]);
    carRunner.stop();

    const armRunner = new SimulationRunner();
    expect(armRunner.start(getPresetById("uno-robot-arm")).ok).toBe(true);
    await new Promise((r) => setTimeout(r, 120));
    const armSnap = armRunner.getSnapshot();
    expect(armSnap.boardStatus["uno1"]?.errors).toEqual([]);
    const joints = armSnap.armJoints["arm1"];
    expect(joints).toBeDefined();
    expect(
      joints!.base !== 90 || joints!.shoulder !== 90 || joints!.elbow !== 90 || joints!.gripper !== 45
    ).toBe(true);
    armRunner.stop();
  });

  test("esp32-wireless-remote responds to HTTP /led and Bluetooth Serial SERVO commands", async () => {
    const runner = new SimulationRunner();
    const startRes = runner.start(getPresetById("esp32-wireless-remote"));
    expect(startRes.ok).toBe(true);
    await new Promise((r) => setTimeout(r, 80));

    const hub = runner.getWirelessHub();
    const httpRes = await hub.dispatchHttpToBoard("esp1", "GET", "/led?state=on");
    expect(httpRes.status).toBe(200);

    hub.btSetPaired("esp1", true);
    hub.btSendToBoard("esp1", "SERVO 135\n");
    await new Promise((r) => setTimeout(r, 80));
    expect(runner.getSnapshot().servoAngles["servo1"]).toBe(135);
    runner.stop();
  });
});
