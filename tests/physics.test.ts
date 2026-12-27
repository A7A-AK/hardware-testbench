import { describe, expect, test } from "bun:test";
import {
  computeCatenaryPoints,
  stepServoPhysics,
  stepSpring,
  type ServoPhysicsState,
  type SpringState,
} from "../src/viewport/physics";

describe("viewport physics helpers", () => {
  test("stepSpring smoothly converges to target without exploding or oscillating forever", () => {
    const state: SpringState = { value: 0, velocity: 0 };
    for (let i = 0; i < 120; i++) {
      stepSpring(state, 1, 220, 24, 1 / 60);
    }
    expect(state.value).toBeGreaterThan(0.99);
    expect(state.value).toBeLessThan(1.01);
    expect(Math.abs(state.velocity)).toBeLessThan(0.05);
  });

  test("stepServoPhysics respects realistic SG90 angular speed limit instead of teleporting", () => {
    const state: ServoPhysicsState = { angle: 0, velocity: 0 };
    // Step 0.05s toward 180 deg at 500 deg/s -> should move at most ~25 deg, not jump straight to 180
    stepServoPhysics(state, 180, 500, 0.05);
    expect(state.angle).toBeGreaterThan(5);
    expect(state.angle).toBeLessThan(40);

    // After 1.0s total (60 steps of 1/60s), it should smoothly reach and settle at 180 deg
    for (let i = 0; i < 60; i++) {
      stepServoPhysics(state, 180, 500, 1 / 60);
    }
    expect(state.angle).toBeGreaterThan(178.5);
    expect(state.angle).toBeLessThanOrEqual(180);
  });

  test("computeCatenaryPoints produces pin-aligned endpoints with smooth gravity sag", () => {
    const pts = computeCatenaryPoints(
      { x: 0, y: 0.35, z: 0 },
      { x: 6, y: 0.35, z: 0 },
      1.2,
      { x: 0, y: 0, z: 0.1 },
      16
    );
    expect(pts.length).toBe(17);
    expect(pts[0]!.x).toBeCloseTo(0, 4);
    expect(pts[0]!.y).toBeCloseTo(0.35, 4);
    expect(pts[16]!.x).toBeCloseTo(6, 4);
    // Midpoint arches up cleanly above the tabletop and carries subtle sway
    const mid = pts[8]!;
    expect(mid.y).toBeGreaterThan(1.0);
    expect(mid.z).toBeCloseTo(0.1, 3);
  });
});
