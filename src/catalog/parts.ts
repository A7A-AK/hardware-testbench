import type { PartCatalogEntry, PartType, PinCapability, PinDef } from "../types/circuit";

export const PITCH = 0.254; // 2.54 mm at 1 unit = 10 mm

export const LED_VF: Record<string, number> = {
  red: 2.0,
  green: 2.2,
  blue: 3.1,
  yellow: 2.1,
  white: 3.2,
};

export const WIRE_COLORS = [
  { name: "Red (Power)", hex: "#ef4444" },
  { name: "Black (GND)", hex: "#262930" },
  { name: "Blue", hex: "#3b82f6" },
  { name: "Green", hex: "#22c55e" },
  { name: "Yellow", hex: "#eab308" },
  { name: "Orange", hex: "#f97316" },
  { name: "Purple", hex: "#a855f7" },
  { name: "White", hex: "#e5e7eb" },
] as const;

export function pinKey(partId: string, pinId: string): string {
  return `${partId}:${pinId}`;
}

export function parsePinKey(key: string): { partId: string; pinId: string } {
  const idx = key.indexOf(":");
  if (idx <= 0 || idx === key.length - 1) {
    return { partId: "", pinId: "" };
  }
  return { partId: key.slice(0, idx), pinId: key.slice(idx + 1) };
}

function buildArduinoUnoPins(): PinDef[] {
  const pins: PinDef[] = [];
  const y = 0.36;
  const topZ = -2.35;
  const botZ = 2.35;
  const pwmSet = new Set([3, 5, 6, 9, 10, 11]);

  pins.push({
    id: "GND3",
    label: "GND",
    role: "ground",
    capabilities: ["gnd"],
    localPos: [-0.508, y, topZ],
    nominalVoltage: 0,
  });

  const topUpper = [13, 12, 11, 10, 9, 8];
  topUpper.forEach((d, idx) => {
    const caps: PinCapability[] = pwmSet.has(d) ? ["digital", "pwm"] : ["digital"];
    pins.push({
      id: `D${d}`,
      label: pwmSet.has(d) ? `D${d}~` : `D${d}`,
      role: "gpio",
      capabilities: caps,
      localPos: [-0.254 + idx * PITCH, y, topZ],
      maxVoltage: 5.5,
      nominalVoltage: 5,
      gpioNumber: d,
    });
  });

  const topLower = [7, 6, 5, 4, 3, 2, 1, 0];
  topLower.forEach((d, idx) => {
    const caps: PinCapability[] = pwmSet.has(d) ? ["digital", "pwm"] : ["digital"];
    pins.push({
      id: `D${d}`,
      label: pwmSet.has(d) ? `D${d}~` : `D${d}`,
      role: "gpio",
      capabilities: caps,
      localPos: [1.422 + idx * PITCH, y, topZ],
      maxVoltage: 5.5,
      nominalVoltage: 5,
      gpioNumber: d,
    });
  });

  pins.push(
    {
      id: "3.3V",
      label: "3.3V",
      role: "power",
      capabilities: ["power-out"],
      localPos: [-0.508, y, botZ],
      nominalVoltage: 3.3,
      maxVoltage: 3.6,
    },
    {
      id: "5V",
      label: "5V",
      role: "power",
      capabilities: ["power-out"],
      localPos: [-0.254, y, botZ],
      nominalVoltage: 5.0,
      maxVoltage: 5.5,
    },
    {
      id: "GND1",
      label: "GND",
      role: "ground",
      capabilities: ["gnd"],
      localPos: [0, y, botZ],
      nominalVoltage: 0,
    },
    {
      id: "GND2",
      label: "GND",
      role: "ground",
      capabilities: ["gnd"],
      localPos: [0.254, y, botZ],
      nominalVoltage: 0,
    },
    {
      id: "VIN",
      label: "VIN",
      role: "power",
      capabilities: ["power-in"],
      localPos: [0.508, y, botZ],
      minVoltage: 7.0,
      maxVoltage: 12.0,
      nominalVoltage: 9.0,
    }
  );

  for (let a = 0; a <= 5; a++) {
    const caps: PinCapability[] = ["digital", "adc"];
    if (a === 4) caps.push("i2c-sda");
    if (a === 5) caps.push("i2c-scl");
    pins.push({
      id: `A${a}`,
      label: a === 4 ? "A4/SDA" : a === 5 ? "A5/SCL" : `A${a}`,
      role: "analog",
      capabilities: caps,
      localPos: [1.422 + a * PITCH, y, botZ],
      maxVoltage: 5.5,
      nominalVoltage: 5,
      gpioNumber: 14 + a,
      analogChannel: a,
    });
  }

  return pins;
}

function buildEsp32Pins(): PinDef[] {
  const pins: PinDef[] = [];
  const y = 0.34;
  const topZ = -1.12;
  const botZ = 1.12;
  const startX = -1.524;

  const adcPins = new Set([2, 4, 12, 13, 14, 15, 25, 26, 27, 32, 33, 34, 35]);
  const inputOnlyPins = new Set([34, 35]);

  const makeGpio = (num: number, x: number, z: number): PinDef => {
    const caps: PinCapability[] = inputOnlyPins.has(num)
      ? ["digital", "input-only"]
      : ["digital", "pwm"];
    if (adcPins.has(num)) caps.push("adc");
    if (num === 21) caps.push("i2c-sda");
    if (num === 22) caps.push("i2c-scl");
    const suffix = num === 21 ? "/SDA" : num === 22 ? "/SCL" : inputOnlyPins.has(num) ? " (IN)" : "";
    return {
      id: `GPIO${num}`,
      label: `GPIO${num}${suffix}`,
      role: "gpio",
      capabilities: caps,
      localPos: [x, y, z],
      maxVoltage: 3.6,
      nominalVoltage: 3.3,
      gpioNumber: num,
    };
  };

  const topOrder: Array<string | number> = [
    "3V3", "GND1", 15, 2, 4, 16, 17, 5, 18, 19, 21, 22, 23,
  ];
  topOrder.forEach((item, idx) => {
    const x = startX + idx * PITCH;
    if (item === "3V3") {
      pins.push({
        id: "3V3",
        label: "3V3",
        role: "power",
        capabilities: ["power-out"],
        localPos: [x, y, topZ],
        nominalVoltage: 3.3,
        maxVoltage: 3.6,
      });
    } else if (item === "GND1") {
      pins.push({
        id: "GND1",
        label: "GND",
        role: "ground",
        capabilities: ["gnd"],
        localPos: [x, y, topZ],
        nominalVoltage: 0,
      });
    } else if (typeof item === "number") {
      pins.push(makeGpio(item, x, topZ));
    }
  });

  const botOrder: Array<string | number> = [
    "VIN", "GND2", 13, 12, 14, 27, 26, 25, 33, 32, 35, 34,
  ];
  botOrder.forEach((item, idx) => {
    const x = startX + idx * PITCH;
    if (item === "VIN") {
      pins.push({
        id: "VIN",
        label: "VIN (5V)",
        role: "power",
        capabilities: ["power-in", "power-out"],
        localPos: [x, y, botZ],
        minVoltage: 4.5,
        maxVoltage: 5.5,
        nominalVoltage: 5.0,
      });
    } else if (item === "GND2") {
      pins.push({
        id: "GND2",
        label: "GND",
        role: "ground",
        capabilities: ["gnd"],
        localPos: [x, y, botZ],
        nominalVoltage: 0,
      });
    } else if (typeof item === "number") {
      pins.push(makeGpio(item, x, botZ));
    }
  });

  return pins;
}

const BB_ROWS_TOP = ["a", "b", "c", "d", "e"] as const;
const BB_ROWS_BOT = ["f", "g", "h", "i", "j"] as const;
const BB_COLS = 30;
const BB_RAIL_HOLES = 25;

function buildBreadboardPins(): PinDef[] {
  const pins: PinDef[] = [];
  const y = 0.86;
  const colStartX = -((BB_COLS - 1) * PITCH) / 2;

  for (let col = 1; col <= BB_COLS; col++) {
    const x = colStartX + (col - 1) * PITCH;
    BB_ROWS_TOP.forEach((row, rIdx) => {
      pins.push({
        id: `${row}${col}`,
        label: `${row}${col}`,
        role: "breadboard",
        capabilities: ["passive"],
        localPos: [x, y, -1.397 + rIdx * PITCH],
      });
    });
    BB_ROWS_BOT.forEach((row, rIdx) => {
      pins.push({
        id: `${row}${col}`,
        label: `${row}${col}`,
        role: "breadboard",
        capabilities: ["passive"],
        localPos: [x, y, 0.381 + rIdx * PITCH],
      });
    });
  }

  const railX = (idx: number): number => {
    const group = Math.floor(idx / 5);
    const inGroup = idx % 5;
    const colOffset = 1 + group * 6 + inGroup;
    return colStartX + colOffset * PITCH;
  };

  for (let i = 0; i < BB_RAIL_HOLES; i++) {
    const num = i + 1;
    const x = railX(i);
    pins.push(
      {
        id: `top-${num}`,
        label: `Top - (${num})`,
        role: "breadboard",
        capabilities: ["passive"],
        localPos: [x, y, -2.28],
      },
      {
        id: `top+${num}`,
        label: `Top + (${num})`,
        role: "breadboard",
        capabilities: ["passive"],
        localPos: [x, y, -2.026],
      },
      {
        id: `bot+${num}`,
        label: `Bot + (${num})`,
        role: "breadboard",
        capabilities: ["passive"],
        localPos: [x, y, 2.026],
      },
      {
        id: `bot-${num}`,
        label: `Bot - (${num})`,
        role: "breadboard",
        capabilities: ["passive"],
        localPos: [x, y, 2.28],
      }
    );
  }

  return pins;
}

export function getBreadboardInternalEdges(partId: string): Array<[string, string]> {
  const edges: Array<[string, string]> = [];

  for (let col = 1; col <= BB_COLS; col++) {
    for (let r = 0; r < BB_ROWS_TOP.length - 1; r++) {
      edges.push([pinKey(partId, `${BB_ROWS_TOP[r]}${col}`), pinKey(partId, `${BB_ROWS_TOP[r + 1]}${col}`)]);
    }
    for (let r = 0; r < BB_ROWS_BOT.length - 1; r++) {
      edges.push([pinKey(partId, `${BB_ROWS_BOT[r]}${col}`), pinKey(partId, `${BB_ROWS_BOT[r + 1]}${col}`)]);
    }
  }

  for (const prefix of ["top+", "top-", "bot+", "bot-"]) {
    for (let i = 1; i < BB_RAIL_HOLES; i++) {
      edges.push([pinKey(partId, `${prefix}${i}`), pinKey(partId, `${prefix}${i + 1}`)]);
    }
  }

  return edges;
}

export const PART_CATALOG: Record<PartType, PartCatalogEntry> = {
  "arduino-uno": {
    type: "arduino-uno",
    name: "Arduino Uno R3",
    shortName: "Uno R3",
    category: "boards",
    description: "5V ATmega328P microcontroller board with 14 digital I/O, 6 PWM, and 6 10-bit ADC pins.",
    sizeMm: [68.6, 12, 53.4],
    logicVoltage: 5.0,
    maxPinCurrentMa: 40,
    maxBoardCurrentMa: 200,
    defaultParams: { usbPowered: true },
    pins: buildArduinoUnoPins(),
  },
  "esp32-devkit": {
    type: "esp32-devkit",
    name: "ESP32 DevKit V1",
    shortName: "ESP32",
    category: "boards",
    description: "3.3V dual-core Wi-Fi & Bluetooth microcontroller with 12-bit ADC and PWM outputs.",
    sizeMm: [54.5, 12, 28.0],
    logicVoltage: 3.3,
    maxPinCurrentMa: 40,
    maxBoardCurrentMa: 250,
    wifiCurrentMa: 80,
    btCurrentMa: 35,
    defaultParams: { usbPowered: true },
    pins: buildEsp32Pins(),
  },
  "breadboard-half": {
    type: "breadboard-half",
    name: "Half-Size Breadboard",
    shortName: "Breadboard",
    category: "power",
    description: "400-point solderless breadboard with 30 columns (a-e, f-j) and top/bottom power rails.",
    sizeMm: [83.0, 8.5, 55.0],
    defaultParams: {},
    pins: buildBreadboardPins(),
  },
  "dc-supply": {
    type: "dc-supply",
    name: "DC Power Supply",
    shortName: "DC Supply",
    category: "power",
    description: "Configurable bench DC source (3.3V, 5V, 9V, 12V) with power switch, isolated ground, and CC load meter.",
    sizeMm: [46.0, 22.0, 34.0],
    defaultParams: { voltage: 5, maxCurrentMa: 1000, enabled: true },
    pins: [
      {
        id: "VCC",
        label: "VCC (+)",
        role: "power",
        capabilities: ["power-out"],
        localPos: [1.55, 0.72, -0.55],
        nominalVoltage: 5,
        maxVoltage: 12,
      },
      {
        id: "GND",
        label: "GND (-)",
        role: "ground",
        capabilities: ["gnd"],
        localPos: [1.55, 0.72, 0.55],
        nominalVoltage: 0,
      },
    ],
  },
  resistor: {
    type: "resistor",
    name: "Resistor",
    shortName: "Resistor",
    category: "outputs",
    description: "Axial through-hole resistor with live 4-band color rings.",
    sizeMm: [18.0, 5.0, 6.0],
    defaultParams: { ohms: 220 },
    pins: [
      { id: "A", label: "Lead A", role: "passive", capabilities: ["passive"], localPos: [-0.85, 0.22, 0] },
      { id: "B", label: "Lead B", role: "passive", capabilities: ["passive"], localPos: [0.85, 0.22, 0] },
    ],
  },
  led: {
    type: "led",
    name: "5mm LED",
    shortName: "LED",
    category: "outputs",
    description: "Polarized 5mm LED rated for 20 mA (burns out above 25 mA).",
    sizeMm: [10.0, 12.0, 10.0],
    defaultParams: { color: "red" },
    pins: [
      { id: "ANODE", label: "Anode (+)", role: "signal", capabilities: ["passive"], localPos: [-0.22, 0.16, 0] },
      { id: "CATHODE", label: "Cathode (-)", role: "signal", capabilities: ["passive"], localPos: [0.22, 0.16, 0] },
    ],
  },
  "servo-sg90": {
    type: "servo-sg90",
    name: "Micro Servo SG90",
    shortName: "SG90 Servo",
    category: "outputs",
    description: "180-degree positional micro servo (4.8V-6V VCC, PWM signal).",
    sizeMm: [23.0, 26.0, 12.2],
    defaultParams: { angle: 90 },
    pins: [
      { id: "GND", label: "GND", role: "ground", capabilities: ["gnd"], localPos: [1.38, 0.22, -PITCH], nominalVoltage: 0 },
      {
        id: "VCC",
        label: "VCC (5V)",
        role: "power",
        capabilities: ["power-in"],
        localPos: [1.38, 0.22, 0],
        minVoltage: 4.8,
        maxVoltage: 6.0,
        nominalVoltage: 5.0,
      },
      {
        id: "SIG",
        label: "SIG (PWM)",
        role: "signal",
        capabilities: ["digital"],
        localPos: [1.38, 0.22, PITCH],
        maxVoltage: 6.0,
      },
    ],
  },
  "servo-mg996r": {
    type: "servo-mg996r",
    name: "Metal-Gear Servo MG996R",
    shortName: "MG996R Servo",
    category: "outputs",
    description: "High-torque metal-gear standard servo (4.8V-7.2V, 180° PWM) for robotic arm joints.",
    sizeMm: [40.7, 38.0, 19.7],
    defaultParams: { angle: 90 },
    pins: [
      { id: "GND", label: "GND", role: "ground", capabilities: ["gnd"], localPos: [2.25, 0.24, -PITCH], nominalVoltage: 0 },
      {
        id: "VCC",
        label: "VCC (6V)",
        role: "power",
        capabilities: ["power-in"],
        localPos: [2.25, 0.24, 0],
        minVoltage: 4.8,
        maxVoltage: 7.2,
        nominalVoltage: 6.0,
      },
      {
        id: "SIG",
        label: "SIG (PWM)",
        role: "signal",
        capabilities: ["digital"],
        localPos: [2.25, 0.24, PITCH],
        maxVoltage: 6.0,
      },
    ],
  },
  "dc-motor-wheel": {
    type: "dc-motor-wheel",
    name: "TT Geared Motor + Wheel",
    shortName: "Wheel Motor",
    category: "outputs",
    description: "Bidirectional yellow TT gearmotor with rubber tire (3V-9V, ~200mA at 6V). Use an L298N driver.",
    sizeMm: [70.0, 65.0, 36.0],
    defaultParams: { resistanceOhms: 30, maxRpm: 200 },
    pins: [
      { id: "M+", label: "M+ (Motor +)", role: "passive", capabilities: ["passive"], localPos: [-2.15, 0.34, -0.22], maxVoltage: 12.0 },
      { id: "M-", label: "M- (Motor -)", role: "passive", capabilities: ["passive"], localPos: [-2.15, 0.34, 0.22], maxVoltage: 12.0 },
    ],
  },
  "l298n-driver": {
    type: "l298n-driver",
    name: "L298N Dual Motor Driver",
    shortName: "L298N",
    category: "outputs",
    description: "Dual H-bridge motor driver (5V-35V VS, 2A/ch, onboard 5V reg) with ENA/IN1-4/ENB control.",
    sizeMm: [43.0, 27.0, 43.0],
    defaultParams: { enaJumper: true, enbJumper: true, reg5vEnabled: true },
    pins: [
      {
        id: "VS",
        label: "12V (VS)",
        role: "power",
        capabilities: ["power-in"],
        localPos: [-1.45, 0.48, 1.92],
        minVoltage: 5.0,
        maxVoltage: 35.0,
        nominalVoltage: 9.0,
      },
      { id: "GND", label: "GND", role: "ground", capabilities: ["gnd"], localPos: [-1.05, 0.48, 1.92], nominalVoltage: 0 },
      {
        id: "5V",
        label: "5V",
        role: "power",
        capabilities: ["power-out"],
        localPos: [-0.65, 0.48, 1.92],
        nominalVoltage: 5.0,
        maxVoltage: 5.5,
      },
      { id: "ENA", label: "ENA (PWM A)", role: "signal", capabilities: ["digital"], localPos: [0.05, 0.36, 1.92], maxVoltage: 5.5 },
      { id: "IN1", label: "IN1", role: "signal", capabilities: ["digital"], localPos: [0.05 + PITCH, 0.36, 1.92], maxVoltage: 5.5 },
      { id: "IN2", label: "IN2", role: "signal", capabilities: ["digital"], localPos: [0.05 + PITCH * 2, 0.36, 1.92], maxVoltage: 5.5 },
      { id: "IN3", label: "IN3", role: "signal", capabilities: ["digital"], localPos: [0.05 + PITCH * 3, 0.36, 1.92], maxVoltage: 5.5 },
      { id: "IN4", label: "IN4", role: "signal", capabilities: ["digital"], localPos: [0.05 + PITCH * 4, 0.36, 1.92], maxVoltage: 5.5 },
      { id: "ENB", label: "ENB (PWM B)", role: "signal", capabilities: ["digital"], localPos: [0.05 + PITCH * 5, 0.36, 1.92], maxVoltage: 5.5 },
      { id: "OUT1", label: "OUT1 (Ch A+)", role: "signal", capabilities: ["passive"], localPos: [-1.92, 0.48, -0.32], maxVoltage: 35.0 },
      { id: "OUT2", label: "OUT2 (Ch A-)", role: "signal", capabilities: ["passive"], localPos: [-1.92, 0.48, 0.22], maxVoltage: 35.0 },
      { id: "OUT3", label: "OUT3 (Ch B+)", role: "signal", capabilities: ["passive"], localPos: [1.92, 0.48, -0.32], maxVoltage: 35.0 },
      { id: "OUT4", label: "OUT4 (Ch B-)", role: "signal", capabilities: ["passive"], localPos: [1.92, 0.48, 0.22], maxVoltage: 35.0 },
    ],
  },
  "pca9685-driver": {
    type: "pca9685-driver",
    name: "PCA9685 I2C Servo Driver",
    shortName: "PCA9685",
    category: "outputs",
    description: "I2C PWM servo driver (Adafruit_PWMServoDriver) exposing 6 roomy servo channels CH0-CH5.",
    sizeMm: [62.0, 12.0, 25.0],
    defaultParams: { address: 64 },
    pins: [
      { id: "GND", label: "GND", role: "ground", capabilities: ["gnd"], localPos: [-2.75, 0.34, -0.45], nominalVoltage: 0 },
      {
        id: "VCC",
        label: "VCC (Logic)",
        role: "power",
        capabilities: ["power-in"],
        localPos: [-2.75, 0.34, -0.45 + PITCH],
        minVoltage: 3.0,
        maxVoltage: 5.5,
        nominalVoltage: 5.0,
      },
      { id: "SCL", label: "SCL", role: "signal", capabilities: ["i2c-scl"], localPos: [-2.75, 0.34, -0.45 + PITCH * 2], maxVoltage: 5.5 },
      { id: "SDA", label: "SDA", role: "signal", capabilities: ["i2c-sda"], localPos: [-2.75, 0.34, -0.45 + PITCH * 3], maxVoltage: 5.5 },
      {
        id: "V+",
        label: "V+ (Servo Power)",
        role: "power",
        capabilities: ["power-in"],
        localPos: [-0.35, 0.48, -0.95],
        minVoltage: 4.8,
        maxVoltage: 6.5,
        nominalVoltage: 5.0,
      },
      { id: "GND_V", label: "GND (Servo Power)", role: "ground", capabilities: ["gnd"], localPos: [0.25, 0.48, -0.95], nominalVoltage: 0 },
      { id: "CH0", label: "CH0 (PWM)", role: "signal", capabilities: ["digital"], localPos: [-1.45, 0.34, 0.95], maxVoltage: 6.0 },
      { id: "CH1", label: "CH1 (PWM)", role: "signal", capabilities: ["digital"], localPos: [-0.87, 0.34, 0.95], maxVoltage: 6.0 },
      { id: "CH2", label: "CH2 (PWM)", role: "signal", capabilities: ["digital"], localPos: [-0.29, 0.34, 0.95], maxVoltage: 6.0 },
      { id: "CH3", label: "CH3 (PWM)", role: "signal", capabilities: ["digital"], localPos: [0.29, 0.34, 0.95], maxVoltage: 6.0 },
      { id: "CH4", label: "CH4 (PWM)", role: "signal", capabilities: ["digital"], localPos: [0.87, 0.34, 0.95], maxVoltage: 6.0 },
      { id: "CH5", label: "CH5 (PWM)", role: "signal", capabilities: ["digital"], localPos: [1.45, 0.34, 0.95], maxVoltage: 6.0 },
    ],
  },
  "robot-arm-4dof": {
    type: "robot-arm-4dof",
    name: "4-DOF Robotic Arm",
    shortName: "4-DOF Arm",
    category: "outputs",
    description: "Articulated 4-servo robotic arm (Base, Shoulder, Elbow, Gripper) driven by Servo.h or PCA9685.",
    sizeMm: [56.0, 130.0, 56.0],
    defaultParams: { base: 90, shoulder: 90, elbow: 90, gripper: 45 },
    pins: [
      { id: "GND", label: "GND", role: "ground", capabilities: ["gnd"], localPos: [-0.95, 0.36, 2.35], nominalVoltage: 0 },
      {
        id: "VCC",
        label: "VCC (5V)",
        role: "power",
        capabilities: ["power-in"],
        localPos: [-0.57, 0.36, 2.35],
        minVoltage: 4.8,
        maxVoltage: 6.5,
        nominalVoltage: 5.0,
      },
      { id: "BASE", label: "BASE (PWM)", role: "signal", capabilities: ["digital"], localPos: [-0.19, 0.36, 2.35], maxVoltage: 6.0 },
      { id: "SHOULDER", label: "SHOULDER (PWM)", role: "signal", capabilities: ["digital"], localPos: [0.19, 0.36, 2.35], maxVoltage: 6.0 },
      { id: "ELBOW", label: "ELBOW (PWM)", role: "signal", capabilities: ["digital"], localPos: [0.57, 0.36, 2.35], maxVoltage: 6.0 },
      { id: "GRIPPER", label: "GRIPPER (PWM)", role: "signal", capabilities: ["digital"], localPos: [0.95, 0.36, 2.35], maxVoltage: 6.0 },
    ],
  },
  buzzer: {
    type: "buzzer",
    name: "Piezo Buzzer",
    shortName: "Buzzer",
    category: "outputs",
    description: "3V-5V polarized piezo buzzer with visual sound pulse and optional Web Audio.",
    sizeMm: [14.0, 10.0, 14.0],
    defaultParams: {},
    pins: [
      {
        id: "POS",
        label: "POS (+)",
        role: "signal",
        capabilities: ["digital"],
        localPos: [-0.38, 0.16, 0],
        minVoltage: 3.0,
        maxVoltage: 5.5,
      },
      { id: "NEG", label: "NEG (-)", role: "ground", capabilities: ["gnd"], localPos: [0.38, 0.16, 0], nominalVoltage: 0 },
    ],
  },
  "oled-ssd1306": {
    type: "oled-ssd1306",
    name: "128x64 I2C OLED",
    shortName: "OLED",
    category: "outputs",
    description: "SSD1306 128x64 monochrome I2C OLED display (3.3V-5V).",
    sizeMm: [27.3, 6.0, 27.8],
    defaultParams: {},
    pins: [
      { id: "GND", label: "GND", role: "ground", capabilities: ["gnd"], localPos: [-0.381, 0.34, -1.16], nominalVoltage: 0 },
      {
        id: "VCC",
        label: "VCC",
        role: "power",
        capabilities: ["power-in"],
        localPos: [-0.127, 0.34, -1.16],
        minVoltage: 3.0,
        maxVoltage: 5.5,
        nominalVoltage: 3.3,
      },
      { id: "SCL", label: "SCL", role: "signal", capabilities: ["i2c-scl"], localPos: [0.127, 0.34, -1.16], maxVoltage: 5.5 },
      { id: "SDA", label: "SDA", role: "signal", capabilities: ["i2c-sda"], localPos: [0.381, 0.34, -1.16], maxVoltage: 5.5 },
    ],
  },
  "push-button": {
    type: "push-button",
    name: "Tactile Push Button",
    shortName: "Button",
    category: "inputs",
    description: "Momentary normally-open tactile switch clickable in 3D during simulation.",
    sizeMm: [12.0, 8.0, 12.0],
    defaultParams: {},
    pins: [
      { id: "A", label: "Terminal A", role: "passive", capabilities: ["passive"], localPos: [-0.45, 0.16, 0] },
      { id: "B", label: "Terminal B", role: "passive", capabilities: ["passive"], localPos: [0.45, 0.16, 0] },
    ],
  },
  potentiometer: {
    type: "potentiometer",
    name: "Rotary Potentiometer",
    shortName: "Potentiometer",
    category: "inputs",
    description: "3-terminal linear resistive voltage divider (default 10k) with rotatable 3D shaft.",
    sizeMm: [18.0, 18.0, 18.0],
    defaultParams: { ohms: 10000, position: 0.5 },
    pins: [
      { id: "VCC", label: "VCC", role: "passive", capabilities: ["passive"], localPos: [-0.38, 0.18, 0.82], maxVoltage: 12 },
      { id: "SIG", label: "SIG (Wiper)", role: "signal", capabilities: ["passive"], localPos: [0, 0.18, 0.82], maxVoltage: 12 },
      { id: "GND", label: "GND", role: "passive", capabilities: ["passive"], localPos: [0.38, 0.18, 0.82], maxVoltage: 12 },
    ],
  },
  "hc-sr04": {
    type: "hc-sr04",
    name: "HC-SR04 Ultrasonic",
    shortName: "HC-SR04",
    category: "inputs",
    description: "5V ultrasonic distance sensor (2-400 cm). ECHO outputs 5V (use a divider for ESP32).",
    sizeMm: [45.0, 18.0, 20.0],
    defaultParams: { distanceCm: 35 },
    pins: [
      {
        id: "VCC",
        label: "VCC (5V)",
        role: "power",
        capabilities: ["power-in"],
        localPos: [-0.381, 0.22, 0.92],
        minVoltage: 4.5,
        maxVoltage: 5.5,
        nominalVoltage: 5.0,
      },
      { id: "TRIG", label: "TRIG", role: "signal", capabilities: ["digital"], localPos: [-0.127, 0.22, 0.92], maxVoltage: 5.5 },
      {
        id: "ECHO",
        label: "ECHO (5V out)",
        role: "signal",
        capabilities: ["digital"],
        localPos: [0.127, 0.22, 0.92],
        nominalVoltage: 5.0,
        maxVoltage: 5.5,
      },
      { id: "GND", label: "GND", role: "ground", capabilities: ["gnd"], localPos: [0.381, 0.22, 0.92], nominalVoltage: 0 },
    ],
  },
  dht22: {
    type: "dht22",
    name: "DHT22 Temp/Humidity",
    shortName: "DHT22",
    category: "inputs",
    description: "Digital temperature (-40 to 80 C) and humidity (0-100%) sensor (3.3V-5V).",
    sizeMm: [15.1, 10.0, 25.0],
    defaultParams: { tempC: 24.0, humidity: 52.0 },
    pins: [
      {
        id: "VCC",
        label: "VCC",
        role: "power",
        capabilities: ["power-in"],
        localPos: [-PITCH, 0.22, 1.15],
        minVoltage: 3.0,
        maxVoltage: 5.5,
        nominalVoltage: 3.3,
      },
      { id: "DATA", label: "DATA", role: "signal", capabilities: ["digital"], localPos: [0, 0.22, 1.15], maxVoltage: 5.5 },
      { id: "GND", label: "GND", role: "ground", capabilities: ["gnd"], localPos: [PITCH, 0.22, 1.15], nominalVoltage: 0 },
    ],
  },
};

export const CATALOG_LIST: PartCatalogEntry[] = Object.values(PART_CATALOG);

export function getPartDef(type: PartType): PartCatalogEntry {
  return PART_CATALOG[type];
}

export function getPinDef(type: PartType, pinId: string): PinDef | undefined {
  return PART_CATALOG[type]?.pins.find((p) => p.id === pinId);
}

export function isBoardType(type: PartType): type is "arduino-uno" | "esp32-devkit" {
  return type === "arduino-uno" || type === "esp32-devkit";
}
