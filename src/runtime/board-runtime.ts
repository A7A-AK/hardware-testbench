import { getPartDef, getPinDef, isBoardType, pinKey } from "../catalog/parts";
import { evaluateCircuit } from "../electrical/erc";
import { buildNetlist, traceDigitalSignal, type NetlistGraph } from "../electrical/netlist";
import type {
  ArmJointAngles,
  BoardPinMode,
  BoardPinState,
  BoardRuntimeStatus,
  CircuitProject,
  ElectricalDiagnostic,
  ElectricalReport,
  PartInstance,
  SerialLine,
  SimulationSnapshot,
} from "../types/circuit";
import { VirtualWirelessHub, type HttpRequestContext, type HttpResponse } from "../wireless/hub";
import { getGlyph5x7 } from "./font5x7";
import { compileTranspiledSketch, transpileIno } from "./transpiler";

class AbortSimError extends Error {
  constructor() {
    super("Simulation stopped");
  }
}

export interface StartResult {
  ok: boolean;
  boardStatus: Record<string, BoardRuntimeStatus>;
}

const OLED_W = 128;
const OLED_H = 64;

export function mapPulseUsToAngle(us: number): number {
  const n = Number(us);
  const clamped = Math.max(500, Math.min(2500, Number.isFinite(n) ? n : 1500));
  return Math.round(((clamped - 500) / 2000) * 180);
}

export function computeMotorRpm(vDiff: number, maxRpm = 200): number {
  if (Math.abs(vDiff) < 1.2) return 0;
  const scaled = Math.max(-2, Math.min(2, vDiff / 6.0)) * maxRpm;
  return Math.round(scaled);
}

export class SimulationRunner {
  private project: CircuitProject | null = null;
  private running = false;
  private startTimeMs = 0;
  private abortController: AbortController | null = null;
  private boardAbortControllers = new Map<string, AbortController>();
  private boardFactories = new Map<string, ReturnType<typeof compileTranspiledSketch>>();
  private wirelessHub = new VirtualWirelessHub();
  private hubUnsub: (() => void) | null = null;

  private boardPinStates: Record<string, Record<string, BoardPinState>> = {};
  private boardStatus: Record<string, BoardRuntimeStatus> = {};
  private dynamicDiagnostics: ElectricalDiagnostic[] = [];
  private dynamicDiagKeys = new Set<string>();

  private serialLogs: SerialLine[] = [];
  private serialTxAtMs: Record<string, number> = {};
  private hcSr04PulseAtMs: Record<string, number> = {};
  private supplyEnabled: Record<string, boolean> = {};
  private nextSerialId = 1;

  private servoAngles: Record<string, number> = {};
  private motorSpeeds: Record<string, number> = {};
  private armJoints: Record<string, ArmJointAngles> = {};
  private buzzerFreqHz: Record<string, number> = {};
  private oledBuffers: Record<string, Uint8Array> = {};
  private pressedButtons = new Set<string>();
  private potPositions: Record<string, number> = {};
  private sensorValues: Record<string, Record<string, number>> = {};
  private hcSr04Triggered = new Set<string>();

  private electrical: ElectricalReport = {
    diagnostics: [],
    pinVoltages: {},
    nets: [],
    componentStates: {},
    boardPower: {},
    shortedNets: [],
  };
  private currentNetlist: NetlistGraph | null = null;
  private listeners = new Set<(snap: SimulationSnapshot) => void>();
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.ensureHubSubscription();
  }

  private ensureHubSubscription(): void {
    if (this.hubUnsub) return;
    this.hubUnsub = this.wirelessHub.onChange(() => {
      if (this.running) {
        this.recomputeElectrical();
        this.scheduleNotify();
      }
    });
  }

  getWirelessHub(): VirtualWirelessHub {
    return this.wirelessHub;
  }

  onUpdate(cb: (snap: SimulationSnapshot) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emitNow(): void {
    const snap = this.getSnapshot();
    for (const cb of this.listeners) cb(snap);
  }

  private scheduleNotify(): void {
    if (this.notifyTimer) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      this.emitNow();
    }, 16);
  }

  clearSerial(): void {
    this.serialLogs = [];
    this.emitNow();
  }

  setButtonPressed(partId: string, pressed: boolean): void {
    if (pressed) this.pressedButtons.add(partId);
    else this.pressedButtons.delete(partId);
    if (this.project) {
      this.recomputeElectrical();
      this.emitNow();
    }
  }

  setPotPosition(partId: string, position: number): void {
    this.potPositions[partId] = Math.max(0, Math.min(1, position));
    if (this.project) {
      this.recomputeElectrical();
      this.emitNow();
    }
  }

  setSensorValues(partId: string, values: Record<string, number>): void {
    this.sensorValues[partId] = { ...(this.sensorValues[partId] ?? {}), ...values };
    this.scheduleNotify();
  }

  setSupplyEnabled(partId: string, enabled: boolean): void {
    this.supplyEnabled[partId] = enabled;
    if (this.project) {
      this.recomputeElectrical();
      this.emitNow();
    }
  }

  resetBoard(boardId: string): void {
    if (!this.running || !this.project) return;
    const board = this.project.parts.find((p) => p.id === boardId && isBoardType(p.type));
    const factory = this.boardFactories.get(boardId);
    if (!board || !factory) return;

    this.boardAbortControllers.get(boardId)?.abort();
    const ctrl = new AbortController();
    this.boardAbortControllers.set(boardId, ctrl);
    this.boardPinStates[boardId] = {};
    this.recomputeElectrical();
    this.boardStatus[boardId] = { boardId, state: "running", errors: [], warnings: [] };
    void this.runBoard(board, factory, ctrl.signal);
    this.emitNow();
  }

  private recomputeElectrical(): void {
    if (!this.project) return;
    this.currentNetlist = buildNetlist(this.project, this.pressedButtons);
    this.electrical = evaluateCircuit(this.project, {
      boardPinStates: this.boardPinStates,
      closedButtons: this.pressedButtons,
      potPositions: this.potPositions,
      supplyEnabled: this.supplyEnabled,
      clampShorts: true,
      radioActivity: this.wirelessHub.getRadioActivity(),
      includeStaticSensorOutputs: true,
      dynamicDiagnostics: this.dynamicDiagnostics,
    });

    // Update buzzers and geared DC motors from live electrical state
    for (const part of this.project.parts) {
      if (part.type === "dc-motor-wheel") {
        const st = this.electrical.componentStates[part.id];
        const vDiff = st?.vccVoltage ?? 0;
        const maxRpm = Number(part.params.maxRpm ?? 200);
        this.motorSpeeds[part.id] = computeMotorRpm(vDiff, maxRpm);
        continue;
      }
      if (part.type !== "buzzer") continue;
      const st = this.electrical.componentStates[part.id];
      const posNet = this.currentNetlist.pinToNet.get(pinKey(part.id, "POS"));
      let toneHz = 0;
      if (posNet) {
        for (const [bId, pins] of Object.entries(this.boardPinStates)) {
          for (const [pId, pState] of Object.entries(pins)) {
            if (pState.toneFreqHz && this.currentNetlist.pinToNet.get(pinKey(bId, pId)) === posNet) {
              toneHz = pState.toneFreqHz;
            }
          }
        }
      }
      if (toneHz > 0 && st?.powered) {
        this.buzzerFreqHz[part.id] = toneHz;
      } else if (st?.active) {
        this.buzzerFreqHz[part.id] = 2000;
      } else {
        this.buzzerFreqHz[part.id] = 0;
      }
    }
  }

  private addDynamicDiagnostic(
    dedupKey: string,
    diag: Omit<ElectricalDiagnostic, "id">
  ): void {
    if (this.dynamicDiagKeys.has(dedupKey)) return;
    this.dynamicDiagKeys.add(dedupKey);
    this.dynamicDiagnostics.push({ ...diag, id: `dyn-${this.dynamicDiagnostics.length + 1}` });
  }

  start(project: CircuitProject): StartResult {
    this.stop();
    this.ensureHubSubscription();
    this.project = structuredClone(project);
    this.wirelessHub.reset();
    this.boardPinStates = {};
    this.boardStatus = {};
    this.dynamicDiagnostics = [];
    this.dynamicDiagKeys.clear();
    this.serialLogs = [];
    this.serialTxAtMs = {};
    this.hcSr04PulseAtMs = {};
    this.supplyEnabled = {};
    this.boardFactories.clear();
    this.servoAngles = {};
    this.motorSpeeds = {};
    this.armJoints = {};
    this.buzzerFreqHz = {};
    this.oledBuffers = {};
    this.pressedButtons.clear();
    this.potPositions = {};
    this.sensorValues = {};
    this.hcSr04Triggered.clear();

    for (const part of this.project.parts) {
      if (part.type === "potentiometer") {
        this.potPositions[part.id] = Number(part.params.position ?? 0.5);
      } else if (part.type === "dc-supply") {
        this.supplyEnabled[part.id] = part.params.enabled !== false;
      } else if (part.type === "servo-sg90" || part.type === "servo-mg996r") {
        this.servoAngles[part.id] = Number(part.params.angle ?? 90);
      } else if (part.type === "dc-motor-wheel") {
        this.motorSpeeds[part.id] = 0;
      } else if (part.type === "robot-arm-4dof") {
        this.armJoints[part.id] = {
          base: Number(part.params.base ?? 90),
          shoulder: Number(part.params.shoulder ?? 90),
          elbow: Number(part.params.elbow ?? 90),
          gripper: Number(part.params.gripper ?? 45),
        };
      } else if (part.type === "buzzer") {
        this.buzzerFreqHz[part.id] = 0;
      } else if (part.type === "oled-ssd1306") {
        this.oledBuffers[part.id] = new Uint8Array(OLED_W * OLED_H);
      } else if (part.type === "hc-sr04") {
        this.sensorValues[part.id] = { distanceCm: Number(part.params.distanceCm ?? 35) };
      } else if (part.type === "dht22") {
        this.sensorValues[part.id] = {
          tempC: Number(part.params.tempC ?? 24),
          humidity: Number(part.params.humidity ?? 52),
        };
      } else if (isBoardType(part.type)) {
        this.boardPinStates[part.id] = {};
      }
    }

    this.recomputeElectrical();

    const boards = this.project.parts.filter((p) => isBoardType(p.type));
    const compiledBoards: Array<{
      board: PartInstance;
      factory: ReturnType<typeof compileTranspiledSketch>;
    }> = [];
    let anyCompileError = false;

    for (const board of boards) {
      const powered = this.electrical.boardPower[board.id]?.powered ?? false;
      if (!board.sketch.trim()) {
        this.boardStatus[board.id] = { boardId: board.id, state: "idle", errors: [], warnings: [] };
        continue;
      }
      const res = transpileIno(board.sketch, board.type as "arduino-uno" | "esp32-devkit");
      if (!res.ok) {
        anyCompileError = true;
        this.boardStatus[board.id] = {
          boardId: board.id,
          state: "error",
          errors: res.errors,
          warnings: res.warnings,
        };
        continue;
      }
      if (!powered) {
        this.boardStatus[board.id] = {
          boardId: board.id,
          state: "idle",
          errors: [],
          warnings: [...res.warnings, { line: 1, message: `${board.label} is not powered (enable USB power or supply VIN).` }],
        };
        continue;
      }
      compiledBoards.push({ board, factory: compileTranspiledSketch(res.code) });
      this.boardStatus[board.id] = {
        boardId: board.id,
        state: "running",
        errors: [],
        warnings: res.warnings,
      };
    }

    if (anyCompileError && compiledBoards.length === 0) {
      this.running = false;
      this.emitNow();
      return { ok: false, boardStatus: { ...this.boardStatus } };
    }

    this.running = true;
    this.startTimeMs = performance.now();
    this.abortController = new AbortController();
    this.boardAbortControllers.clear();

    for (const { board, factory } of compiledBoards) {
      this.boardFactories.set(board.id, factory);
      const ctrl = new AbortController();
      this.boardAbortControllers.set(board.id, ctrl);
      void this.runBoard(board, factory, ctrl.signal);
    }

    this.emitNow();
    return { ok: !anyCompileError, boardStatus: { ...this.boardStatus } };
  }

  stop(): void {
    this.running = false;
    for (const ctrl of this.boardAbortControllers.values()) {
      ctrl.abort();
    }
    this.boardAbortControllers.clear();
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    if (this.notifyTimer) {
      clearTimeout(this.notifyTimer);
      this.notifyTimer = null;
    }
    for (const id of Object.keys(this.buzzerFreqHz)) {
      this.buzzerFreqHz[id] = 0;
    }
    for (const st of Object.values(this.boardStatus)) {
      if (st.state === "running") st.state = "idle";
    }
    this.emitNow();
  }

  dispose(): void {
    this.stop();
    this.hubUnsub?.();
    this.hubUnsub = null;
    this.listeners.clear();
  }

  private resolvePinId(board: PartInstance, pinArg: number | string): string | null {
    if (typeof pinArg === "string") {
      if (getPinDef(board.type, pinArg)) return pinArg;
      const num = Number(pinArg);
      if (!Number.isNaN(num)) return this.resolvePinId(board, num);
      return null;
    }
    const n = Math.trunc(pinArg);
    if (board.type === "arduino-uno") {
      if (n >= 0 && n <= 13) return `D${n}`;
      if (n >= 14 && n <= 19) return `A${n - 14}`;
      return null;
    }
    const id = `GPIO${n}`;
    return getPinDef("esp32-devkit", id) ? id : null;
  }

  private async runBoard(
    board: PartInstance,
    factory: ReturnType<typeof compileTranspiledSketch>,
    signal: AbortSignal
  ): Promise<void> {
    let yieldCounter = 0;
    let lastYieldTime = performance.now();

    const cooperativeYield = async (): Promise<void> => {
      if (signal.aborted) throw new AbortSimError();
      yieldCounter++;
      const now = performance.now();
      if (yieldCounter >= 40 || now - lastYieldTime >= 6) {
        yieldCounter = 0;
        lastYieldTime = now;
        await new Promise<void>((resolve, reject) => {
          if (signal.aborted) {
            reject(new AbortSimError());
            return;
          }
          const onAbort = () => {
            clearTimeout(t);
            reject(new AbortSimError());
          };
          const t = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
          }, 0);
          signal.addEventListener("abort", onAbort, { once: true });
        });
      }
    };

    const cancellableDelay = (ms: number): Promise<void> => {
      if (signal.aborted) return Promise.reject(new AbortSimError());
      const clamped = Math.max(0, Math.min(ms, 60000));
      return new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(t);
          reject(new AbortSimError());
        };
        const t = setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        }, clamped);
        signal.addEventListener("abort", onAbort, { once: true });
      });
    };

    const hw = this.createBoardHardwareApi(board, cancellableDelay);

    try {
      const entry = await factory(hw, cooperativeYield);
      if (entry.setup) {
        await entry.setup();
        this.recomputeElectrical();
        this.scheduleNotify();
      }
      while (!signal.aborted && entry.loop) {
        const before = performance.now();
        await entry.loop();
        this.recomputeElectrical();
        this.scheduleNotify();
        const elapsed = performance.now() - before;
        if (elapsed < 8) {
          await cancellableDelay(8);
        } else {
          await cooperativeYield();
        }
      }
    } catch (err) {
      if (err instanceof AbortSimError) return;
      const msg = err instanceof Error ? err.message : String(err);
      const st = this.boardStatus[board.id];
      if (st) {
        st.state = "error";
        st.errors.push({ line: 1, message: `Runtime error: ${msg}` });
      }
      this.emitNow();
    }
  }

  private createBoardHardwareApi(
    board: PartInstance,
    cancellableDelay: (ms: number) => Promise<void>
  ) {
    const project = this.project!;
    const boardDef = getPartDef(board.type);
    const logicV = boardDef.logicVoltage ?? 5.0;
    const hub = this.wirelessHub;

    const appendSerial = (text: string, newline: boolean) => {
      const str = String(text);
      this.serialTxAtMs[board.id] = performance.now();
      if (!newline && this.serialLogs.length > 0 && this.serialLogs[this.serialLogs.length - 1]!.boardId === board.id && !this.serialLogs[this.serialLogs.length - 1]!.text.endsWith("\n")) {
        this.serialLogs[this.serialLogs.length - 1]!.text += str;
      } else {
        this.serialLogs.push({
          id: this.nextSerialId++,
          timestampMs: Math.round(performance.now() - this.startTimeMs),
          boardId: board.id,
          boardLabel: board.label,
          text: newline ? `${str}\n` : str,
        });
      }
      if (this.serialLogs.length > 200) this.serialLogs = this.serialLogs.slice(-200);
      this.scheduleNotify();
    };

    const getPinState = (pinId: string): BoardPinState => {
      const map = this.boardPinStates[board.id]!;
      if (!map[pinId]) {
        map[pinId] = { mode: "INPUT", digitalValue: 0, pwmDuty: 0 };
      }
      return map[pinId]!;
    };

    const checkInputOnly = (pinId: string, apiName: string): boolean => {
      const def = getPinDef(board.type, pinId);
      if (def?.capabilities.includes("input-only")) {
        this.addDynamicDiagnostic(`inonly:${board.id}:${pinId}`, {
          severity: "error",
          code: "PIN_CONFLICT",
          title: `Cannot write to input-only pin ${board.label}:${pinId}`,
          detail: `${apiName} attempted to drive ${board.label} ${pinId}, which is input-only on ESP32.`,
          fixHint: "Move this output to a standard output-capable GPIO such as GPIO25, GPIO26, or GPIO27.",
          partIds: [board.id],
          pinKeys: [pinKey(board.id, pinId)],
          wireIds: [],
        });
        return true;
      }
      return false;
    };

    const findPartsOnNet = (pinId: string, partType: PartInstance["type"], targetPinId: string): PartInstance[] => {
      const graph = this.currentNetlist;
      if (!graph) return [];
      const net = graph.pinToNet.get(pinKey(board.id, pinId));
      if (!net) return [];
      return project.parts.filter(
        (p) => p.type === partType && graph.pinToNet.get(pinKey(p.id, targetPinId)) === net
      );
    };

    const pinMode = (pinArg: number | string, mode: BoardPinMode) => {
      const pinId = this.resolvePinId(board, pinArg);
      if (!pinId) return;
      if (mode === "OUTPUT" && checkInputOnly(pinId, "pinMode")) return;
      const st = getPinState(pinId);
      st.mode = mode;
      this.recomputeElectrical();
      this.scheduleNotify();
    };

    const digitalWrite = (pinArg: number | string, val: number | boolean) => {
      const pinId = this.resolvePinId(board, pinArg);
      if (!pinId) return;
      if (checkInputOnly(pinId, "digitalWrite")) return;
      const high = val ? 1 : 0;
      const st = getPinState(pinId);
      st.digitalValue = high;
      st.pwmDuty = high;
      st.toneFreqHz = undefined;
      if (high === 1) {
        // Detect HC-SR04 TRIG pulse
        const now = performance.now();
        for (const us of findPartsOnNet(pinId, "hc-sr04", "TRIG")) {
          this.hcSr04Triggered.add(us.id);
          this.hcSr04PulseAtMs[us.id] = now;
        }
      }
      this.recomputeElectrical();
      this.scheduleNotify();
    };

    const digitalRead = (pinArg: number | string): 0 | 1 => {
      const pinId = this.resolvePinId(board, pinArg);
      if (!pinId) return 0;
      const v = this.electrical.pinVoltages[pinKey(board.id, pinId)];
      if (v === null || v === undefined) {
        const st = this.boardPinStates[board.id]?.[pinId];
        return st?.mode === "INPUT_PULLUP" ? 1 : 0;
      }
      return v >= logicV * 0.5 ? 1 : 0;
    };

    const analogRead = (pinArg: number | string): number => {
      const pinId = this.resolvePinId(board, pinArg);
      if (!pinId) return 0;
      const def = getPinDef(board.type, pinId);
      if (def && !def.capabilities.includes("adc")) {
        this.addDynamicDiagnostic(`noadc:${board.id}:${pinId}`, {
          severity: "warning",
          code: "UNSUPPORTED_PIN_MODE",
          title: `analogRead on non-ADC pin ${board.label}:${pinId}`,
          detail: `${board.label} pin ${pinId} does not support ADC input.`,
          fixHint: board.type === "arduino-uno" ? "Use pins A0 through A5 for analogRead." : "Use an ADC-capable ESP32 GPIO.",
          partIds: [board.id],
          pinKeys: [pinKey(board.id, pinId)],
          wireIds: [],
        });
      }
      const v = this.electrical.pinVoltages[pinKey(board.id, pinId)] ?? 0;
      const maxAdc = board.type === "arduino-uno" ? 1023 : 4095;
      const ratio = Math.max(0, Math.min(1, v / logicV));
      return Math.round(ratio * maxAdc);
    };

    const analogWrite = (pinArg: number | string, value: number) => {
      const pinId = this.resolvePinId(board, pinArg);
      if (!pinId) return;
      if (checkInputOnly(pinId, "analogWrite")) return;
      const def = getPinDef(board.type, pinId);
      if (def && !def.capabilities.includes("pwm")) {
        this.addDynamicDiagnostic(`nopwm:${board.id}:${pinId}`, {
          severity: "warning",
          code: "UNSUPPORTED_PIN_MODE",
          title: `analogWrite on non-PWM pin ${board.label}:${pinId}`,
          detail: `${board.label} pin ${pinId} does not support hardware PWM.`,
          fixHint: "Use a PWM-capable pin (D3, D5, D6, D9, D10, D11 on Arduino Uno).",
          partIds: [board.id],
          pinKeys: [pinKey(board.id, pinId)],
          wireIds: [],
        });
      }
      const duty = Math.max(0, Math.min(255, Number(value))) / 255;
      const st = getPinState(pinId);
      st.mode = "OUTPUT";
      st.pwmDuty = duty;
      st.digitalValue = duty >= 0.5 ? 1 : 0;
      this.recomputeElectrical();
      this.scheduleNotify();
    };

    const tone = (pinArg: number | string, freqHz: number) => {
      const pinId = this.resolvePinId(board, pinArg);
      if (!pinId) return;
      if (checkInputOnly(pinId, "tone")) return;
      const st = getPinState(pinId);
      st.mode = "OUTPUT";
      st.digitalValue = 1;
      st.pwmDuty = 0.5;
      st.toneFreqHz = Math.max(50, Math.min(10000, Number(freqHz) || 1000));
      this.recomputeElectrical();
      this.scheduleNotify();
    };

    const noTone = (pinArg: number | string) => {
      const pinId = this.resolvePinId(board, pinArg);
      if (!pinId) return;
      const st = getPinState(pinId);
      st.digitalValue = 0;
      st.pwmDuty = 0;
      st.toneFreqHz = undefined;
      this.recomputeElectrical();
      this.scheduleNotify();
    };

    const pulseIn = (pinArg: number | string, _state: number): number => {
      const pinId = this.resolvePinId(board, pinArg);
      if (!pinId || !this.currentNetlist) return 0;
      const boardPinKey = pinKey(board.id, pinId);
      for (const us of project.parts) {
        if (us.type !== "hc-sr04") continue;
        if (!this.electrical.componentStates[us.id]?.powered) continue;
        if (!traceDigitalSignal(project, this.currentNetlist, boardPinKey, us.id, "ECHO")) continue;
        if (!this.hcSr04Triggered.has(us.id)) continue;
        const dist = this.sensorValues[us.id]?.distanceCm ?? Number(us.params.distanceCm ?? 35);
        return Math.round(dist * 58.2);
      }
      return 0;
    };

    const applyServoAngleOnNet = (netId: string | undefined, deg: number) => {
      const graph = this.currentNetlist;
      if (!netId || !graph) return;
      const clamped = Math.max(0, Math.min(180, Math.round(Number(deg))));
      const jointPins: Array<[string, keyof ArmJointAngles]> = [
        ["BASE", "base"],
        ["SHOULDER", "shoulder"],
        ["ELBOW", "elbow"],
        ["GRIPPER", "gripper"],
      ];
      for (const p of project.parts) {
        if (!this.electrical.componentStates[p.id]?.powered) continue;
        if ((p.type === "servo-sg90" || p.type === "servo-mg996r") && graph.pinToNet.get(pinKey(p.id, "SIG")) === netId) {
          this.servoAngles[p.id] = clamped;
        } else if (p.type === "robot-arm-4dof") {
          for (const [armPin, jointKey] of jointPins) {
            if (graph.pinToNet.get(pinKey(p.id, armPin)) === netId) {
              const cur = this.armJoints[p.id] ?? { base: 90, shoulder: 90, elbow: 90, gripper: 45 };
              this.armJoints[p.id] = { ...cur, [jointKey]: clamped };
            }
          }
        }
      }
    };

    const createServo = () => {
      let attachedPinId: string | null = null;
      let angle = 90;
      const driveAngle = (deg: number) => {
        angle = Math.max(0, Math.min(180, Math.round(Number(deg))));
        if (!attachedPinId || !this.currentNetlist) return;
        const net = this.currentNetlist.pinToNet.get(pinKey(board.id, attachedPinId));
        applyServoAngleOnNet(net, angle);
        this.scheduleNotify();
      };
      return {
        attach: (pinArg: number | string) => {
          attachedPinId = this.resolvePinId(board, pinArg);
          if (attachedPinId) {
            const st = getPinState(attachedPinId);
            st.mode = "OUTPUT";
          }
        },
        attached: () => attachedPinId !== null,
        write: (deg: number) => driveAngle(deg),
        writeMicroseconds: (us: number) => driveAngle(mapPulseUsToAngle(us)),
        read: () => angle,
      };
    };

    const createPCA9685 = (_addr = 0x40) => {
      let pwmFreq = 50;
      const findPoweredPcas = (): PartInstance[] => {
        const graph = this.currentNetlist;
        if (!graph) return [];
        const sdaPin = board.type === "arduino-uno" ? "A4" : "GPIO21";
        const sclPin = board.type === "arduino-uno" ? "A5" : "GPIO22";
        const sdaNet = graph.pinToNet.get(pinKey(board.id, sdaPin));
        const sclNet = graph.pinToNet.get(pinKey(board.id, sclPin));
        return project.parts.filter(
          (p) =>
            p.type === "pca9685-driver" &&
            this.electrical.componentStates[p.id]?.powered &&
            graph.pinToNet.get(pinKey(p.id, "SDA")) === sdaNet &&
            graph.pinToNet.get(pinKey(p.id, "SCL")) === sclNet
        );
      };
      const driveChannelUs = (channel: number, pulseUs: number) => {
        const ch = Math.trunc(Number(channel));
        if (ch < 0 || ch > 5 || !this.currentNetlist) return;
        const deg = mapPulseUsToAngle(pulseUs);
        for (const pca of findPoweredPcas()) {
          const chNet = this.currentNetlist.pinToNet.get(pinKey(pca.id, `CH${ch}`));
          applyServoAngleOnNet(chNet, deg);
        }
        this.scheduleNotify();
      };
      return {
        begin: () => true,
        setOscillatorFrequency: (_hz: number) => {},
        setPWMFreq: (hz: number) => {
          pwmFreq = Math.max(24, Math.min(1526, Number(hz) || 50));
        },
        setPWM: (channel: number, on: number, off: number) => {
          const ticks = Math.max(0, Math.min(4096, Number(off) - Number(on)));
          const periodUs = 1_000_000 / pwmFreq;
          const pulseUs = (ticks / 4096) * periodUs;
          driveChannelUs(channel, pulseUs);
        },
        writeMicroseconds: (channel: number, us: number) => {
          driveChannelUs(channel, Number(us));
        },
      };
    };

    const createDHT = (pinArg: number | string, _type: number) => {
      const pinId = this.resolvePinId(board, pinArg);
      const findDht = (): PartInstance | undefined => {
        if (!pinId) return undefined;
        return findPartsOnNet(pinId, "dht22", "DATA").find(
          (d) => this.electrical.componentStates[d.id]?.powered
        );
      };
      return {
        begin: () => {},
        readTemperature: () => {
          const d = findDht();
          if (!d) return NaN;
          return this.sensorValues[d.id]?.tempC ?? Number(d.params.tempC ?? 24);
        },
        readHumidity: () => {
          const d = findDht();
          if (!d) return NaN;
          return this.sensorValues[d.id]?.humidity ?? Number(d.params.humidity ?? 52);
        },
      };
    };

    const createSSD1306 = (_w = 128, _h = 64) => {
      const scratch = new Uint8Array(OLED_W * OLED_H);
      let cursorX = 0;
      let cursorY = 0;
      let textSize = 1;
      let textColor = 1;

      const setPx = (x: number, y: number, color: number) => {
        const ix = Math.round(x);
        const iy = Math.round(y);
        if (ix >= 0 && ix < OLED_W && iy >= 0 && iy < OLED_H) {
          scratch[iy * OLED_W + ix] = color ? 1 : 0;
        }
      };

      const drawChar = (ch: string) => {
        if (ch === "\n") {
          cursorX = 0;
          cursorY += 8 * textSize;
          return;
        }
        const glyph = getGlyph5x7(ch);
        for (let col = 0; col < 5; col++) {
          const bits = glyph[col]!;
          for (let row = 0; row < 7; row++) {
            if ((bits >> row) & 1) {
              for (let sx = 0; sx < textSize; sx++) {
                for (let sy = 0; sy < textSize; sy++) {
                  setPx(cursorX + col * textSize + sx, cursorY + row * textSize + sy, textColor);
                }
              }
            }
          }
        }
        cursorX += 6 * textSize;
        if (cursorX + 6 * textSize > OLED_W) {
          cursorX = 0;
          cursorY += 8 * textSize;
        }
      };

      const findOleds = (): PartInstance[] => {
        const graph = this.currentNetlist;
        if (!graph) return [];
        const sdaPin = board.type === "arduino-uno" ? "A4" : "GPIO21";
        const sclPin = board.type === "arduino-uno" ? "A5" : "GPIO22";
        const sdaNet = graph.pinToNet.get(pinKey(board.id, sdaPin));
        const sclNet = graph.pinToNet.get(pinKey(board.id, sclPin));
        return project.parts.filter(
          (p) =>
            p.type === "oled-ssd1306" &&
            this.electrical.componentStates[p.id]?.powered &&
            graph.pinToNet.get(pinKey(p.id, "SDA")) === sdaNet &&
            graph.pinToNet.get(pinKey(p.id, "SCL")) === sclNet
        );
      };

      return {
        begin: () => true,
        clearDisplay: () => {
          scratch.fill(0);
          cursorX = 0;
          cursorY = 0;
        },
        setTextSize: (s: number) => {
          textSize = Math.max(1, Math.min(4, Math.round(Number(s) || 1)));
        },
        setTextColor: (c: number) => {
          textColor = c ? 1 : 0;
        },
        setCursor: (x: number, y: number) => {
          cursorX = Math.round(Number(x) || 0);
          cursorY = Math.round(Number(y) || 0);
        },
        print: (val: unknown) => {
          for (const ch of String(val)) drawChar(ch);
        },
        println: (val: unknown = "") => {
          for (const ch of String(val)) drawChar(ch);
          drawChar("\n");
        },
        drawPixel: (x: number, y: number, c: number) => setPx(x, y, c),
        drawLine: (x0: number, y0: number, x1: number, y1: number, c: number) => {
          const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
          for (let i = 0; i <= steps; i++) {
            setPx(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, c);
          }
        },
        drawRect: (x: number, y: number, w: number, h: number, c: number) => {
          for (let i = 0; i < w; i++) {
            setPx(x + i, y, c);
            setPx(x + i, y + h - 1, c);
          }
          for (let j = 0; j < h; j++) {
            setPx(x, y + j, c);
            setPx(x + w - 1, y + j, c);
          }
        },
        fillRect: (x: number, y: number, w: number, h: number, c: number) => {
          for (let i = 0; i < w; i++) {
            for (let j = 0; j < h; j++) {
              setPx(x + i, y + j, c);
            }
          }
        },
        display: () => {
          for (const oled of findOleds()) {
            this.oledBuffers[oled.id] = new Uint8Array(scratch);
          }
          this.scheduleNotify();
        },
      };
    };

    const createWebServer = (_port = 80) => {
      let currentReq: HttpRequestContext | null = null;
      let pendingRes: HttpResponse | null = null;
      return {
        on: (path: string, handler: () => unknown | Promise<unknown>) => {
          hub.registerRoute(board.id, path, async (req) => {
            currentReq = req;
            pendingRes = null;
            await handler();
            const res = pendingRes ?? { status: 200, contentType: "text/plain", body: "" };
            currentReq = null;
            pendingRes = null;
            return res;
          });
        },
        begin: () => {
          hub.startWebServer(board.id);
        },
        handleClient: () => {},
        send: (status: number, contentType = "text/plain", body = "") => {
          pendingRes = { status, contentType, body: String(body) };
        },
        arg: (name: string) => currentReq?.args[name] ?? "",
        hasArg: (name: string) => Boolean(currentReq && name in currentReq.args),
        uri: () => currentReq?.uri ?? "/",
      };
    };

    const createHTTPClient = () => {
      let targetUrl = "";
      let lastBody = "";
      return {
        begin: (url: string) => {
          targetUrl = String(url);
          return true;
        },
        addHeader: (_name: string, _val: string) => {},
        GET: async () => {
          const res = await hub.httpClientRequest(board.id, "GET", targetUrl);
          lastBody = res.body;
          return res.status;
        },
        POST: async (payload = "") => {
          const res = await hub.httpClientRequest(board.id, "POST", targetUrl, String(payload));
          lastBody = res.body;
          return res.status;
        },
        getString: () => lastBody,
        end: () => {},
      };
    };

    const createBluetoothSerial = () => ({
      begin: (name = "ESP32_BT") => {
        const ok = hub.btBegin(board.id, String(name));
        this.recomputeElectrical();
        return ok;
      },
      end: () => {
        hub.btEnd(board.id);
        this.recomputeElectrical();
      },
      available: () => hub.btAvailable(board.id),
      read: () => hub.btReadChar(board.id),
      readString: () => hub.btReadString(board.id),
      readStringUntil: (term: string) => hub.btReadString(board.id, String(term)),
      print: (val: unknown) => hub.btSendFromBoard(board.id, String(val)),
      println: (val: unknown = "") => hub.btSendFromBoard(board.id, `${String(val)}\n`),
      write: (val: number | string) =>
        hub.btSendFromBoard(board.id, typeof val === "number" ? String.fromCharCode(val) : String(val)),
      hasClient: () => hub.btHasClient(board.id),
    });

    const WiFi = {
      mode: (m: "WIFI_STA" | "WIFI_AP" | "WIFI_AP_STA") => {
        hub.wifiSetMode(board.id, m);
        this.recomputeElectrical();
      },
      begin: (ssid: string, pass = "") => {
        const st = hub.wifiConnect(board.id, String(ssid), String(pass));
        this.recomputeElectrical();
        return st;
      },
      softAP: (ssid: string, pass = "") => {
        const ok = hub.wifiSoftAp(board.id, String(ssid), String(pass));
        this.recomputeElectrical();
        return ok;
      },
      disconnect: () => {
        hub.wifiDisconnect(board.id);
        this.recomputeElectrical();
      },
      status: () => hub.getBoardWifi(board.id).status,
      localIP: () => hub.getBoardWifi(board.id).localIP,
      softAPIP: () => hub.getBoardWifi(board.id).softAPIP,
      RSSI: () => hub.getBoardWifi(board.id).rssi,
      scanNetworks: () => hub.wifiScan().length,
      SSID: (idx?: number) => {
        if (idx === undefined) return hub.getBoardWifi(board.id).ssid;
        return hub.wifiScan()[idx]?.ssid ?? "";
      },
    };

    const BLEDevice = {
      init: (name: string) => {
        hub.bleInit(board.id, String(name));
        this.recomputeElectrical();
      },
      createServer: () => ({
        createService: (serviceUuid: string) => {
          hub.bleCreateService(board.id, String(serviceUuid));
          return {
            createCharacteristic: (charUuid: string, _props?: unknown) => {
              hub.bleCreateCharacteristic(board.id, String(serviceUuid), String(charUuid), [
                "read",
                "write",
                "notify",
              ]);
              return {
                setValue: (val: unknown) => hub.bleSetValue(board.id, String(charUuid), String(val), false),
                getValue: () => hub.bleGetValue(board.id, String(charUuid)),
                notify: () => hub.bleNotify(board.id, String(charUuid)),
                onWrite: (cb: (val: string) => void | Promise<void>) =>
                  hub.bleOnWrite(board.id, String(charUuid), cb),
              };
            },
            start: () => {},
          };
        },
      }),
      startAdvertising: () => {
        hub.bleStartAdvertising(board.id);
        this.recomputeElectrical();
      },
    };

    const Serial = {
      begin: (_baud: number) => {},
      print: (val: unknown) => appendSerial(String(val), false),
      println: (val: unknown = "") => appendSerial(String(val), true),
    };

    const unoNoRadio = (api: string): never => {
      throw new Error(`Arduino Uno has no onboard Wi-Fi or Bluetooth radio (${api} requires ESP32 DevKit V1).`);
    };

    const isUno = board.type === "arduino-uno";
    const guardedWiFi = isUno
      ? new Proxy({}, { get: (_t, prop) => () => unoNoRadio(`WiFi.${String(prop)}`) })
      : WiFi;
    const guardedBLE = isUno
      ? new Proxy({}, { get: (_t, prop) => () => unoNoRadio(`BLEDevice.${String(prop)}`) })
      : BLEDevice;

    return {
      HIGH: 1,
      LOW: 0,
      INPUT: "INPUT" as const,
      OUTPUT: "OUTPUT" as const,
      INPUT_PULLUP: "INPUT_PULLUP" as const,
      LED_BUILTIN: board.type === "arduino-uno" ? 13 : 2,
      A0: 14,
      A1: 15,
      A2: 16,
      A3: 17,
      A4: 18,
      A5: 19,
      SSD1306_SWITCHCAPVCC: 0x02,
      WHITE: 1,
      BLACK: 0,
      DHT22: 22,
      WIFI_STA: "WIFI_STA" as const,
      WIFI_AP: "WIFI_AP" as const,
      WIFI_AP_STA: "WIFI_AP_STA" as const,
      WL_CONNECTED: "WL_CONNECTED" as const,
      WL_DISCONNECTED: "WL_DISCONNECTED" as const,
      WL_CONNECT_FAILED: "WL_CONNECT_FAILED" as const,
      pinMode,
      digitalWrite,
      digitalRead,
      analogRead,
      analogWrite,
      ledcAttach: (pin: number, _freq: number, _res: number) => pinMode(pin, "OUTPUT"),
      ledcWrite: (pin: number, duty: number) => analogWrite(pin, duty),
      tone,
      noTone,
      pulseIn,
      delay: cancellableDelay,
      delayMicroseconds: async (_us: number) => {
        await cancellableDelay(0);
      },
      millis: () => Math.round(performance.now() - this.startTimeMs),
      micros: () => Math.round((performance.now() - this.startTimeMs) * 1000),
      map: (x: number, inMin: number, inMax: number, outMin: number, outMax: number) =>
        inMax === inMin ? outMin : Math.trunc(((x - inMin) * (outMax - outMin)) / (inMax - inMin) + outMin),
      constrain: (x: number, a: number, b: number) => Math.max(a, Math.min(b, x)),
      min: Math.min,
      max: Math.max,
      abs: Math.abs,
      random: (a: number, b?: number) =>
        b === undefined ? Math.floor(Math.random() * a) : Math.floor(Math.random() * (b - a)) + a,
      Serial,
      Wire: { begin: () => {} },
      WiFi: guardedWiFi,
      BLEDevice: guardedBLE,
      createServo,
      createPCA9685,
      createDHT,
      createSSD1306,
      createWebServer: isUno ? () => unoNoRadio("WebServer") : createWebServer,
      createHTTPClient: isUno ? () => unoNoRadio("HTTPClient") : createHTTPClient,
      createBluetoothSerial: isUno ? () => unoNoRadio("BluetoothSerial") : createBluetoothSerial,
    };
  }

  getSnapshot(): SimulationSnapshot {
    const pressedObj: Record<string, boolean> = {};
    for (const id of this.pressedButtons) pressedObj[id] = true;
    const sensorDistances: Record<string, number> = {};
    for (const [id, vals] of Object.entries(this.sensorValues)) {
      if (typeof vals.distanceCm === "number") sensorDistances[id] = vals.distanceCm;
    }
    // Fast shallow clone avoids structuredClone overhead on 60 Hz ticks
    const pinStatesCopy: Record<string, Record<string, BoardPinState>> = {};
    for (const [bId, map] of Object.entries(this.boardPinStates)) {
      pinStatesCopy[bId] = { ...map };
    }
    const statusCopy: Record<string, BoardRuntimeStatus> = {};
    for (const [bId, st] of Object.entries(this.boardStatus)) {
      statusCopy[bId] = { ...st, errors: [...st.errors], warnings: [...st.warnings] };
    }
    return {
      running: this.running,
      elapsedMs: this.running ? Math.round(performance.now() - this.startTimeMs) : 0,
      boardPinStates: pinStatesCopy,
      boardStatus: statusCopy,
      serialLogs: [...this.serialLogs],
      serialTxAtMs: { ...this.serialTxAtMs },
      hcSr04PulseAtMs: { ...this.hcSr04PulseAtMs },
      sensorDistances,
      supplyEnabled: { ...this.supplyEnabled },
      servoAngles: { ...this.servoAngles },
      motorSpeeds: { ...this.motorSpeeds },
      armJoints: Object.fromEntries(
        Object.entries(this.armJoints).map(([k, v]) => [k, { ...v }])
      ),
      buzzerFreqHz: { ...this.buzzerFreqHz },
      oledBuffers: { ...this.oledBuffers },
      pressedButtons: pressedObj,
      potPositions: { ...this.potPositions },
      radioActivity: this.wirelessHub.getRadioActivity(),
      electrical: this.electrical,
    };
  }
}
