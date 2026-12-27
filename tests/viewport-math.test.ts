import { describe, expect, test } from "bun:test";
import { resistorColorBands } from "../src/viewport/meshes";

describe("3D mesh helpers", () => {
  test("computes accurate 4-band resistor color codes", () => {
    expect(resistorColorBands(220)).toEqual(["#dc2626", "#dc2626", "#92400e", "#d97706"]); // Red Red Brown Gold
    expect(resistorColorBands(1000)).toEqual(["#92400e", "#111827", "#dc2626", "#d97706"]); // Brown Black Red Gold
    expect(resistorColorBands(10000)).toEqual(["#92400e", "#111827", "#f97316", "#d97706"]); // Brown Black Orange Gold
  });
});
