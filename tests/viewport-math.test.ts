import { describe, expect, test } from "bun:test";
import { getPartDef } from "../src/catalog/parts";
import type { PartType } from "../src/types/circuit";
import { buildPartMesh, computeArmJointRadians, pcbSurfaceColor, resistorColorBands } from "../src/viewport/meshes";
import { findNearestPinCandidate, isValidPinEndpoint } from "../src/viewport/workbench-viewport";

describe("3D mesh helpers", () => {
  test("computes accurate 4-band resistor color codes", () => {
    expect(resistorColorBands(220)).toEqual(["#dc2626", "#dc2626", "#92400e", "#d97706"]); // Red Red Brown Gold
    expect(resistorColorBands(1000)).toEqual(["#92400e", "#111827", "#dc2626", "#d97706"]); // Brown Black Red Gold
    expect(resistorColorBands(10000)).toEqual(["#92400e", "#111827", "#f97316", "#d97706"]); // Brown Black Orange Gold
  });

  test("maps 4-DOF arm joint angles symmetrically and builds 3D meshes with all pins for the 5 new parts", () => {
    const neutral = computeArmJointRadians({ base: 90, shoulder: 90, elbow: 90, gripper: 0 });
    expect(neutral.baseYaw).toBeCloseTo(0, 4);
    expect(neutral.shoulderPitch).toBeCloseTo(0, 4);
    expect(neutral.elbowPitch).toBeCloseTo(0, 4);
    expect(neutral.jawAngle).toBeCloseTo(0, 4);

    const left = computeArmJointRadians({ base: 0, shoulder: 90, elbow: 90, gripper: 180 });
    const right = computeArmJointRadians({ base: 180, shoulder: 90, elbow: 90, gripper: 180 });
    expect(left.baseYaw).toBeCloseTo(Math.PI / 2, 4);
    expect(right.baseYaw).toBeCloseTo(-Math.PI / 2, 4);
    expect(left.jawAngle).toBeGreaterThan(0.3);

    const newTypes: PartType[] = [
      "dc-motor-wheel",
      "l298n-driver",
      "servo-mg996r",
      "pca9685-driver",
      "robot-arm-4dof",
    ];
    for (const type of newTypes) {
      const def = getPartDef(type);
      const handle = buildPartMesh({
        id: `test_${type}`,
        type,
        label: def.shortName,
        x: 0,
        z: 0,
        rotationY: 0,
        params: { ...def.defaultParams },
        sketch: "",
      });
      expect(handle.pinMeshes.size).toBe(def.pins.length);
      for (const pin of def.pins) {
        expect(handle.pinMeshes.has(pin.id)).toBe(true);
      }
    }
  });

  test("findNearestPinCandidate picks closest pin within radiusPx and returns null beyond radiusPx", () => {
    const picked = findNearestPinCandidate(
      100,
      100,
      [
        { id: "a", screenX: 120, screenY: 100 },
        { id: "b", screenX: 110, screenY: 105 },
      ],
      26
    );
    expect(picked?.id).toBe("b");

    const missed = findNearestPinCandidate(
      100,
      100,
      [{ id: "far", screenX: 140, screenY: 100 }],
      26
    );
    expect(missed).toBeNull();
  });

  test("pcbSurfaceColor keeps white tint when texture is present and isValidPinEndpoint rejects deleted parts", () => {
    expect(pcbSurfaceColor(true, 0xdc2626)).toBe(0xffffff);
    expect(pcbSurfaceColor(false, 0xdc2626)).toBe(0xdc2626);

    const parts = [
      { id: "u1", type: "arduino-uno" as const, label: "Uno", x: 0, z: 0, rotationY: 0, params: {}, sketch: "" },
    ];
    expect(isValidPinEndpoint(parts, "u1:D9")).toBe(true);
    expect(isValidPinEndpoint(parts, "u1:NOPE")).toBe(false);
    expect(isValidPinEndpoint(parts, "deleted_part:D9")).toBe(false);
  });
});
