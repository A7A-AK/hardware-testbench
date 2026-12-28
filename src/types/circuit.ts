export type PartType =
  | "arduino-uno"
  | "esp32-devkit"
  | "breadboard-half"
  | "dc-supply"
  | "resistor"
  | "led"
  | "servo-sg90"
  | "servo-mg996r"
  | "dc-motor-wheel"
  | "l298n-driver"
  | "pca9685-driver"
  | "robot-arm-4dof"
  | "buzzer"
  | "oled-ssd1306"
  | "push-button"
  | "potentiometer"
  | "hc-sr04"
  | "dht22";

export type PartCategory = "boards" | "power" | "outputs" | "inputs";

export type PinRole =
  | "power"
  | "ground"
  | "gpio"
  | "analog"
  | "signal"
  | "passive"
  | "breadboard";

export type PinCapability =
  | "digital"
  | "pwm"
  | "adc"
  | "i2c-sda"
  | "i2c-scl"
  | "input-only"
  | "power-out"
  | "power-in"
  | "gnd"
  | "passive";

export interface PinDef {
  id: string;
  label: string;
  role: PinRole;
  capabilities: PinCapability[];
  localPos: [number, number, number];
  minVoltage?: number;
  maxVoltage?: number;
  nominalVoltage?: number;
  gpioNumber?: number;
  analogChannel?: number;
}

export interface PartCatalogEntry {
  type: PartType;
  name: string;
  shortName: string;
  category: PartCategory;
  description: string;
  sizeMm: [number, number, number];
  logicVoltage?: number;
  maxPinCurrentMa?: number;
  maxBoardCurrentMa?: number;
  wifiCurrentMa?: number;
  btCurrentMa?: number;
  defaultParams: Record<string, string | number | boolean>;
  pins: PinDef[];
}

export interface PartInstance {
  id: string;
  type: PartType;
  label: string;
  x: number;
  z: number;
  rotationY: number;
  params: Record<string, string | number | boolean>;
  sketch: string;
}

export interface WireConnection {
  id: string;
  from: string; // "<partId>:<pinId>"
  to: string; // "<partId>:<pinId>"
  color: string;
}

export interface CircuitProject {
  version: 1;
  name: string;
  parts: PartInstance[];
  wires: WireConnection[];
}

export type BoardPinMode = "INPUT" | "OUTPUT" | "INPUT_PULLUP";

export interface BoardPinState {
  mode: BoardPinMode;
  digitalValue: 0 | 1;
  pwmDuty: number; // 0..1
  toneFreqHz?: number;
}

export type DiagnosticSeverity = "error" | "warning";

export type DiagnosticCode =
  | "SHORT_CIRCUIT"
  | "OVER_VOLTAGE"
  | "UNDER_VOLTAGE"
  | "LED_OVER_CURRENT"
  | "REVERSE_POLARITY"
  | "MISSING_GROUND"
  | "PIN_CONFLICT"
  | "BOARD_CURRENT_LIMIT"
  | "UNSUPPORTED_PIN_MODE";

export interface ElectricalDiagnostic {
  id: string;
  severity: DiagnosticSeverity;
  code: DiagnosticCode;
  title: string;
  detail: string;
  fixHint: string;
  partIds: string[];
  pinKeys: string[];
  wireIds: string[];
}

export interface ComponentElectricalState {
  partId: string;
  powered: boolean;
  vccVoltage?: number;
  currentMa: number;
  powerMw?: number;
  brightness?: number;
  burnedOut?: boolean;
  overloaded?: boolean;
  active?: boolean;
}

export interface BoardPowerSummary {
  boardId: string;
  label: string;
  powered: boolean;
  source: "usb" | "vin" | "unpowered";
  logicVoltage: number;
  gpioCurrentMa: number;
  radioCurrentMa: number;
  totalCurrentMa: number;
  maxGpioCurrentMa: number;
}

export interface NetSummary {
  id: string;
  label: string;
  voltage: number | null;
  floating: boolean;
  shorted: boolean;
  pinKeys: string[];
}

export interface ElectricalReport {
  diagnostics: ElectricalDiagnostic[];
  pinVoltages: Record<string, number | null>;
  nets: NetSummary[];
  componentStates: Record<string, ComponentElectricalState>;
  boardPower: Record<string, BoardPowerSummary>;
  shortedNets: string[];
}

export interface RadioActivity {
  wifiActive: boolean;
  btActive: boolean;
}

export interface SerialLine {
  id: number;
  timestampMs: number;
  boardId: string;
  boardLabel: string;
  text: string;
}

export interface SketchMessage {
  line: number;
  message: string;
}

export interface BoardRuntimeStatus {
  boardId: string;
  state: "idle" | "running" | "error";
  errors: SketchMessage[];
  warnings: SketchMessage[];
}

export interface ArmJointAngles {
  base: number;
  shoulder: number;
  elbow: number;
  gripper: number;
}

export interface SimulationSnapshot {
  running: boolean;
  elapsedMs: number;
  boardPinStates: Record<string, Record<string, BoardPinState>>;
  boardStatus: Record<string, BoardRuntimeStatus>;
  serialLogs: SerialLine[];
  serialTxAtMs: Record<string, number>;
  hcSr04PulseAtMs: Record<string, number>;
  sensorDistances: Record<string, number>;
  supplyEnabled: Record<string, boolean>;
  servoAngles: Record<string, number>;
  motorSpeeds: Record<string, number>;
  armJoints: Record<string, ArmJointAngles>;
  buzzerFreqHz: Record<string, number>;
  oledBuffers: Record<string, Uint8Array>;
  pressedButtons: Record<string, boolean>;
  potPositions: Record<string, number>;
  radioActivity: Record<string, RadioActivity>;
  electrical: ElectricalReport;
}
