import { getPartDef, isBoardType, LED_VF, pinKey } from "../catalog/parts";
import type {
  BoardPinState,
  CircuitProject,
  ElectricalDiagnostic,
  PartInstance,
  RadioActivity,
} from "../types/circuit";
import { buildNetlist, type NetlistGraph } from "./netlist";

export interface SolveOptions {
  boardPinStates?: Record<string, Record<string, BoardPinState>>;
  closedButtons?: Set<string>;
  potPositions?: Record<string, number>;
  supplyEnabled?: Record<string, boolean>;
  clampShorts?: boolean;
  radioActivity?: Record<string, RadioActivity>;
  includeStaticSensorOutputs?: boolean;
  dynamicDiagnostics?: ElectricalDiagnostic[];
}

export interface VoltageSourceSpec {
  id: string;
  label: string;
  kind: "power" | "gpio" | "sensor" | "driver";
  partId: string;
  pinId: string;
  posNet: string;
  gndNet: string;
  voltage: number;
  sourceResistanceOhms: number; // 0 = ideal MNA source; >0 = Norton/Thevenin
}

export interface ShortConflict {
  kind: "short" | "pin-conflict";
  netId: string;
  partIds: string[];
  pinKeys: string[];
  detail: string;
}

export interface BoardPowerInfo {
  powered: boolean;
  source: "usb" | "vin" | "unpowered";
  logicVoltage: number;
  gndNet: string;
}

export interface CrossDomainBridge {
  gndA: string;
  gndB: string;
  partIds: string[];
  pinKeys: string[];
}

export interface DCSolution {
  graph: NetlistGraph;
  netVoltages: Map<string, number | null>;
  netGroundDomain: Map<string, string | null>;
  pinVoltages: Record<string, number | null>;
  ledCurrentsMa: Map<string, number>;
  gpioCurrentsMa: Map<string, number>; // pinKey -> absolute mA sourced/sunk
  supplyCurrentsMa: Map<string, number>; // partId -> mA
  driverCurrentsMa: Map<string, number>; // l298n partId -> total output mA
  driverChannelMaxMa: Map<string, number>; // l298n partId -> max single-channel mA
  boardPowerInfo: Map<string, BoardPowerInfo>;
  shortedNets: Set<string>;
  conflicts: ShortConflict[];
  crossDomainBridges: CrossDomainBridge[];
}

interface ResistorBranch {
  netA: string;
  netB: string;
  ohms: number;
}

interface LedBranch {
  partId: string;
  anodeNet: string;
  cathodeNet: string;
  vf: number;
  rDyn: number;
}

function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  if (n === 0) return [];
  const M = A.map((row, i) => [...row, b[i]!]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(M[col]![col]!);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r]![col]!);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-12) {
      continue;
    }
    if (pivotRow !== col) {
      const tmp = M[col]!;
      M[col] = M[pivotRow]!;
      M[pivotRow] = tmp;
    }
    const pivot = M[col]![col]!;
    for (let r = col + 1; r < n; r++) {
      const factor = M[r]![col]! / pivot;
      if (Math.abs(factor) < 1e-15) continue;
      for (let c = col; c <= n; c++) {
        M[r]![c] = M[r]![c]! - factor * M[col]![c]!;
      }
    }
  }

  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = M[i]![n]!;
    for (let j = i + 1; j < n; j++) {
      sum -= M[i]![j]! * x[j]!;
    }
    const diag = M[i]![i]!;
    x[i] = Math.abs(diag) < 1e-12 ? 0 : sum / diag;
  }
  return x;
}

function getBoardGndNet(part: PartInstance, graph: NetlistGraph): string {
  return graph.pinToNet.get(pinKey(part.id, "GND1")) ?? "";
}

function collectSources(
  project: CircuitProject,
  graph: NetlistGraph,
  boardPowerInfo: Map<string, BoardPowerInfo>,
  options: SolveOptions,
  poweredSensors: Set<string>
): { sources: VoltageSourceSpec[]; resistors: ResistorBranch[]; leds: LedBranch[] } {
  const sources: VoltageSourceSpec[] = [];
  const resistors: ResistorBranch[] = [];
  const leds: LedBranch[] = [];

  for (const part of project.parts) {
    if (part.type === "dc-supply") {
      const enabled = options.supplyEnabled?.[part.id] ?? part.params.enabled !== false;
      const posNet = graph.pinToNet.get(pinKey(part.id, "VCC"))!;
      const gndNet = graph.pinToNet.get(pinKey(part.id, "GND"))!;
      if (!enabled) {
        // Off DC supply presents 0V output referenced to its own GND
        sources.push({
          id: `${part.id}:VCC`,
          label: `${part.label} VCC (OFF)`,
          kind: "power",
          partId: part.id,
          pinId: "VCC",
          posNet,
          gndNet,
          voltage: 0,
          sourceResistanceOhms: 0,
        });
        continue;
      }
      const v = Number(part.params.voltage ?? 5);
      sources.push({
        id: `${part.id}:VCC`,
        label: `${part.label} VCC`,
        kind: "power",
        partId: part.id,
        pinId: "VCC",
        posNet,
        gndNet,
        voltage: v,
        sourceResistanceOhms: 0,
      });
    } else if (isBoardType(part.type)) {
      const pInfo = boardPowerInfo.get(part.id);
      if (!pInfo || !pInfo.powered) continue;
      const gndNet = pInfo.gndNet;

      if (part.type === "arduino-uno") {
        sources.push(
          {
            id: `${part.id}:5V`,
            label: `${part.label} 5V`,
            kind: "power",
            partId: part.id,
            pinId: "5V",
            posNet: graph.pinToNet.get(pinKey(part.id, "5V"))!,
            gndNet,
            voltage: 5.0,
            sourceResistanceOhms: 0,
          },
          {
            id: `${part.id}:3.3V`,
            label: `${part.label} 3.3V`,
            kind: "power",
            partId: part.id,
            pinId: "3.3V",
            posNet: graph.pinToNet.get(pinKey(part.id, "3.3V"))!,
            gndNet,
            voltage: 3.3,
            sourceResistanceOhms: 0,
          }
        );
      } else {
        sources.push({
          id: `${part.id}:3V3`,
          label: `${part.label} 3V3`,
          kind: "power",
          partId: part.id,
          pinId: "3V3",
          posNet: graph.pinToNet.get(pinKey(part.id, "3V3"))!,
          gndNet,
          voltage: 3.3,
          sourceResistanceOhms: 0,
        });
        if (pInfo.source === "usb") {
          sources.push({
            id: `${part.id}:VIN`,
            label: `${part.label} VIN (5V USB)`,
            kind: "power",
            partId: part.id,
            pinId: "VIN",
            posNet: graph.pinToNet.get(pinKey(part.id, "VIN"))!,
            gndNet,
            voltage: 5.0,
            sourceResistanceOhms: 0,
          });
        }
      }

      const pinStates = options.boardPinStates?.[part.id];
      if (pinStates) {
        for (const [pinId, st] of Object.entries(pinStates)) {
          const pNet = graph.pinToNet.get(pinKey(part.id, pinId));
          if (!pNet) continue;
          if (st.mode === "OUTPUT") {
            // Square-wave tone() reaches peak logicVoltage for buzzer voltage thresholds
            const duty =
              st.toneFreqHz && st.toneFreqHz > 0
                ? 1
                : st.pwmDuty !== undefined
                ? Math.max(0, Math.min(1, st.pwmDuty))
                : st.digitalValue;
            const outV = duty * pInfo.logicVoltage;
            sources.push({
              id: `${part.id}:${pinId}`,
              label: `${part.label} ${pinId}`,
              kind: "gpio",
              partId: part.id,
              pinId,
              posNet: pNet,
              gndNet,
              voltage: outV,
              sourceResistanceOhms: 0,
            });
          } else if (st.mode === "INPUT_PULLUP") {
            // 45k internal pull-up to logic rail
            const railPin = part.type === "arduino-uno" ? "5V" : "3V3";
            const railNet = graph.pinToNet.get(pinKey(part.id, railPin))!;
            resistors.push({ netA: pNet, netB: railNet, ohms: 45000 });
          }
        }
      }
    } else if (part.type === "resistor") {
      const ohms = Math.max(0.1, Number(part.params.ohms ?? 220));
      resistors.push({
        netA: graph.pinToNet.get(pinKey(part.id, "A"))!,
        netB: graph.pinToNet.get(pinKey(part.id, "B"))!,
        ohms,
      });
    } else if (part.type === "dc-motor-wheel") {
      const ohms = Math.max(5, Number(part.params.resistanceOhms ?? 30));
      resistors.push({
        netA: graph.pinToNet.get(pinKey(part.id, "M+"))!,
        netB: graph.pinToNet.get(pinKey(part.id, "M-"))!,
        ohms,
      });
    } else if (part.type === "potentiometer") {
      const ohms = Math.max(10, Number(part.params.ohms ?? 10000));
      const rawPos = options.potPositions?.[part.id] ?? Number(part.params.position ?? 0.5);
      const pos = Math.max(0.001, Math.min(0.999, rawPos));
      const vccNet = graph.pinToNet.get(pinKey(part.id, "VCC"))!;
      const sigNet = graph.pinToNet.get(pinKey(part.id, "SIG"))!;
      const gndNet = graph.pinToNet.get(pinKey(part.id, "GND"))!;
      resistors.push(
        { netA: vccNet, netB: sigNet, ohms: Math.max(1, ohms * (1 - pos)) },
        { netA: sigNet, netB: gndNet, ohms: Math.max(1, ohms * pos) }
      );
    } else if (part.type === "led") {
      const color = String(part.params.color ?? "red");
      const vf = LED_VF[color] ?? 2.0;
      leds.push({
        partId: part.id,
        anodeNet: graph.pinToNet.get(pinKey(part.id, "ANODE"))!,
        cathodeNet: graph.pinToNet.get(pinKey(part.id, "CATHODE"))!,
        vf,
        rDyn: 25,
      });
    } else if (part.type === "hc-sr04" && (options.includeStaticSensorOutputs ?? true) && poweredSensors.has(part.id)) {
      const echoNet = graph.pinToNet.get(pinKey(part.id, "ECHO"))!;
      const gndNet = graph.pinToNet.get(pinKey(part.id, "GND"))!;
      // Worst-case active ECHO pulse is 5V output when HC-SR04 is powered
      sources.push({
        id: `${part.id}:ECHO`,
        label: `${part.label} ECHO`,
        kind: "sensor",
        partId: part.id,
        pinId: "ECHO",
        posNet: echoNet,
        gndNet,
        voltage: 5.0,
        sourceResistanceOhms: 0,
      });
    }
  }

  return { sources, resistors, leds };
}

function solvePass(
  graph: NetlistGraph,
  sources: VoltageSourceSpec[],
  resistors: ResistorBranch[],
  leds: LedBranch[],
  clampShorts: boolean
): {
  netVoltages: Map<string, number | null>;
  netGroundDomain: Map<string, string | null>;
  sourceCurrentsMa: Map<string, number>;
  ledCurrentsMa: Map<string, number>;
  shortedNets: Set<string>;
  conflicts: ShortConflict[];
  crossDomainBridges: CrossDomainBridge[];
} {
  const shortedNets = new Set<string>();
  const conflicts: ShortConflict[] = [];
  const conflictDedup = new Set<string>();

  // 1. Detect direct shorts and opposing sources on the same net
  const sourcesByNet = new Map<string, VoltageSourceSpec[]>();
  const activeGndNets = new Set<string>();
  for (const s of sources) {
    activeGndNets.add(s.gndNet);
    if (s.posNet === s.gndNet && s.voltage > 0.2) {
      shortedNets.add(s.posNet);
      const dedup = `self:${s.posNet}`;
      if (!conflictDedup.has(dedup)) {
        conflictDedup.add(dedup);
        conflicts.push({
          kind: "short",
          netId: s.posNet,
          partIds: [s.partId],
          pinKeys: [pinKey(s.partId, s.pinId)],
          detail: `${s.label} (${s.voltage.toFixed(1)}V) is directly shorted to GND.`,
        });
      }
      continue;
    }
    if (!sourcesByNet.has(s.posNet)) sourcesByNet.set(s.posNet, []);
    sourcesByNet.get(s.posNet)!.push(s);
  }

  // Detect power/output driven directly into ANY powered ground net
  for (const s of sources) {
    if (s.posNet !== s.gndNet && activeGndNets.has(s.posNet) && s.voltage > 0.2) {
      shortedNets.add(s.posNet);
      const dedup = `gnd:${s.posNet}:${s.id}`;
      if (!conflictDedup.has(dedup)) {
        conflictDedup.add(dedup);
        conflicts.push({
          kind: "short",
          netId: s.posNet,
          partIds: [s.partId],
          pinKeys: [pinKey(s.partId, s.pinId)],
          detail: `${s.label} (${s.voltage.toFixed(1)}V) is directly connected to a GND rail.`,
        });
      }
    }
  }

  // Detect multiple sources on the same net with differing voltages
  for (const [netId, list] of sourcesByNet.entries()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!;
        const b = list[j]!;
        if (a.gndNet === b.gndNet && Math.abs(a.voltage - b.voltage) > 0.2) {
          const bothGpio = a.kind === "gpio" && b.kind === "gpio";
          if (!bothGpio) shortedNets.add(netId);
          const dedup = `pair:${netId}:${a.id}:${b.id}`;
          if (!conflictDedup.has(dedup)) {
            conflictDedup.add(dedup);
            conflicts.push({
              kind: bothGpio ? "pin-conflict" : "short",
              netId,
              partIds: Array.from(new Set([a.partId, b.partId])),
              pinKeys: [pinKey(a.partId, a.pinId), pinKey(b.partId, b.pinId)],
              detail: bothGpio
                ? `Output pins ${a.label} (${a.voltage.toFixed(1)}V) and ${b.label} (${b.voltage.toFixed(1)}V) drive opposing levels on the same net.`
                : `${a.label} (${a.voltage.toFixed(1)}V) and ${b.label} (${b.voltage.toFixed(1)}V) are shorted together on the same net.`,
            });
          }
        }
      }
    }
  }

  // Detect negligible resistance (< 10 ohm) directly between a source and its ground or another rail
  for (const r of resistors) {
    if (r.ohms >= 10) continue;
    const sA = sourcesByNet.get(r.netA)?.[0];
    const sB = sourcesByNet.get(r.netB)?.[0];
    if (sA && activeGndNets.has(r.netB) && sA.voltage > 0.2) {
      shortedNets.add(r.netA);
      conflicts.push({
        kind: "short",
        netId: r.netA,
        partIds: [sA.partId],
        pinKeys: [pinKey(sA.partId, sA.pinId)],
        detail: `${sA.label} has a near-short (${r.ohms} ohm) path to GND.`,
      });
    } else if (sB && activeGndNets.has(r.netA) && sB.voltage > 0.2) {
      shortedNets.add(r.netB);
      conflicts.push({
        kind: "short",
        netId: r.netB,
        partIds: [sB.partId],
        pinKeys: [pinKey(sB.partId, sB.pinId)],
        detail: `${sB.label} has a near-short (${r.ohms} ohm) path to GND.`,
      });
    }
  }

  // 2. Partition all nets into conductive connected components (isolated domains stay isolated!)
  const adj = new Map<string, Set<string>>();
  const addLink = (a: string, b: string) => {
    if (!a || !b || a === b) return;
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a)!.add(b);
    adj.get(b)!.add(a);
  };

  for (const s of sources) {
    if (s.posNet !== s.gndNet) addLink(s.posNet, s.gndNet);
  }
  for (const r of resistors) addLink(r.netA, r.netB);
  for (const l of leds) addLink(l.anodeNet, l.cathodeNet);

  const visited = new Set<string>();
  const netVoltages = new Map<string, number | null>();
  const netGroundDomain = new Map<string, string | null>();
  const sourceCurrentsMa = new Map<string, number>();
  const ledCurrentsMa = new Map<string, number>();
  const crossDomainBridges: CrossDomainBridge[] = [];

  for (const netId of graph.netToPins.keys()) {
    netVoltages.set(netId, null);
    netGroundDomain.set(netId, null);
  }

  // Ensure every active ground net has its own domain even if nothing else links to it
  const allDomainSeeds = new Set<string>([...activeGndNets, ...adj.keys()]);

  for (const seed of allDomainSeeds) {
    if (visited.has(seed)) continue;
    const compNets: string[] = [];
    const q = [seed];
    visited.add(seed);
    while (q.length > 0) {
      const c = q.shift()!;
      compNets.push(c);
      for (const nxt of adj.get(c) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          q.push(nxt);
        }
      }
    }

    const compSet = new Set(compNets);
    const compGnds = compNets.filter((n) => activeGndNets.has(n));
    if (compGnds.length === 0) {
      continue; // Totally floating component with no ground reference
    }

    const refGnd = compGnds[0]!;
    if (compGnds.length === 1) {
      for (const n of compNets) {
        netGroundDomain.set(n, refGnd);
      }
    } else {
      // Multiple physically separate ground nets bridged by a signal or passive element:
      // preserve each ground net's distinct domain identity and report the missing common ground.
      for (let gi = 1; gi < compGnds.length; gi++) {
        crossDomainBridges.push({
          gndA: compGnds[0]!,
          gndB: compGnds[gi]!,
          partIds: [],
          pinKeys: [],
        });
      }
      // Assign each net to its nearest ground domain via multi-source BFS (voltage sources first)
      const domQueue: Array<{ net: string; dom: string }> = [];
      for (const g of compGnds) {
        netGroundDomain.set(g, g);
        domQueue.push({ net: g, dom: g });
      }
      for (const s of sources) {
        if (compSet.has(s.posNet) && activeGndNets.has(s.gndNet) && !netGroundDomain.get(s.posNet)) {
          netGroundDomain.set(s.posNet, s.gndNet);
          domQueue.push({ net: s.posNet, dom: s.gndNet });
        }
      }
      while (domQueue.length > 0) {
        const cur = domQueue.shift()!;
        for (const nxt of adj.get(cur.net) ?? []) {
          if (!netGroundDomain.get(nxt)) {
            netGroundDomain.set(nxt, cur.dom);
            domQueue.push({ net: nxt, dom: cur.dom });
          }
        }
      }
    }

    // Filter elements inside this component
    const compSources: VoltageSourceSpec[] = [];
    const seenPosGnd = new Set<string>();
    for (const s of sources) {
      if (!compSet.has(s.posNet) || !compSet.has(s.gndNet)) continue;
      if (s.posNet === s.gndNet) continue;
      // Avoid duplicate ideal constraints on the exact same node pair (keeps matrix full-rank)
      const pairKey = `${s.posNet}|${s.gndNet}`;
      if (seenPosGnd.has(pairKey)) continue;
      if (shortedNets.has(s.posNet)) {
        if (clampShorts) {
          seenPosGnd.add(pairKey);
          compSources.push({ ...s, voltage: 0 });
        } else if (activeGndNets.has(s.posNet)) {
          continue; // Already tied to GND
        } else {
          seenPosGnd.add(pairKey);
          compSources.push(s);
        }
        continue;
      }
      seenPosGnd.add(pairKey);
      compSources.push(s);
    }

    const compResistors = resistors.filter((r) => compSet.has(r.netA) && compSet.has(r.netB) && r.netA !== r.netB);
    const compLeds = leds.filter((l) => compSet.has(l.anodeNet) && compSet.has(l.cathodeNet) && l.anodeNet !== l.cathodeNet);

    const nonRefNets = compNets.filter((n) => n !== refGnd);
    const netIdx = new Map<string, number>();
    nonRefNets.forEach((n, i) => netIdx.set(n, i));

    const numNodes = nonRefNets.length;
    const numVs = compSources.length;
    const size = numNodes + numVs;

    const ledConducting = new Array<boolean>(compLeds.length).fill(false);
    let nodeVolts = new Array<number>(numNodes).fill(0);
    let vsCurrents = new Array<number>(numVs).fill(0);

    for (let iter = 0; iter < 8; iter++) {
      const A: number[][] = Array.from({ length: size }, () => new Array<number>(size).fill(0));
      const b = new Array<number>(size).fill(0);

      // Tiny leakage to reference ground prevents singular rows on dangling resistor chains
      for (let i = 0; i < numNodes; i++) {
        A[i]![i] = 1e-9;
      }

      // Stamp resistors
      for (const r of compResistors) {
        const g = 1 / r.ohms;
        const ia = netIdx.get(r.netA);
        const ib = netIdx.get(r.netB);
        if (ia !== undefined) A[ia]![ia]! += g;
        if (ib !== undefined) A[ib]![ib]! += g;
        if (ia !== undefined && ib !== undefined) {
          A[ia]![ib]! -= g;
          A[ib]![ia]! -= g;
        }
      }

      // Stamp conducting LEDs as Vf + R_dyn Norton equivalents
      for (let li = 0; li < compLeds.length; li++) {
        if (!ledConducting[li]) continue;
        const led = compLeds[li]!;
        const g = 1 / led.rDyn;
        const ia = netIdx.get(led.anodeNet);
        const ic = netIdx.get(led.cathodeNet);
        if (ia !== undefined) {
          A[ia]![ia]! += g;
          b[ia]! += g * led.vf;
        }
        if (ic !== undefined) {
          A[ic]![ic]! += g;
          b[ic]! -= g * led.vf;
        }
        if (ia !== undefined && ic !== undefined) {
          A[ia]![ic]! -= g;
          A[ic]![ia]! -= g;
        }
      }

      // Stamp ideal voltage sources (V_pos - V_gnd = V)
      for (let vi = 0; vi < numVs; vi++) {
        const s = compSources[vi]!;
        const row = numNodes + vi;
        const ip = netIdx.get(s.posNet);
        const ig = netIdx.get(s.gndNet);
        if (ip !== undefined) {
          A[ip]![row]! += 1;
          A[row]![ip]! += 1;
        }
        if (ig !== undefined) {
          A[ig]![row]! -= 1;
          A[row]![ig]! -= 1;
        }
        b[row] = s.voltage;
      }

      const sol = solveLinearSystem(A, b);
      if (!sol) break;
      nodeVolts = sol.slice(0, numNodes);
      vsCurrents = sol.slice(numNodes);

      const getV = (net: string): number => (net === refGnd ? 0 : nodeVolts[netIdx.get(net)!] ?? 0);
      let changed = false;
      for (let li = 0; li < compLeds.length; li++) {
        const led = compLeds[li]!;
        const vDiff = getV(led.anodeNet) - getV(led.cathodeNet);
        if (!ledConducting[li] && vDiff > led.vf + 0.005) {
          ledConducting[li] = true;
          changed = true;
        } else if (ledConducting[li] && vDiff < led.vf - 0.005) {
          ledConducting[li] = false;
          changed = true;
        }
      }
      if (!changed) break;
    }

    netVoltages.set(refGnd, 0);
    for (let i = 0; i < numNodes; i++) {
      netVoltages.set(nonRefNets[i]!, Number(nodeVolts[i]!.toFixed(4)));
    }
    if (clampShorts) {
      for (const n of compNets) {
        if (shortedNets.has(n)) netVoltages.set(n, 0);
      }
    }

    for (let vi = 0; vi < numVs; vi++) {
      const s = compSources[vi]!;
      const ma = Math.abs(vsCurrents[vi] ?? 0) * 1000;
      sourceCurrentsMa.set(s.id, ma);
    }

    for (let li = 0; li < compLeds.length; li++) {
      const led = compLeds[li]!;
      if (!ledConducting[li]) {
        ledCurrentsMa.set(led.partId, 0);
      } else {
        const va = netVoltages.get(led.anodeNet) ?? 0;
        const vc = netVoltages.get(led.cathodeNet) ?? 0;
        const ma = Math.max(0, ((va - vc - led.vf) / led.rDyn) * 1000);
        ledCurrentsMa.set(led.partId, ma);
      }
    }
  }

  return { netVoltages, netGroundDomain, sourceCurrentsMa, ledCurrentsMa, shortedNets, conflicts, crossDomainBridges };
}

export function solveCircuitDC(project: CircuitProject, options: SolveOptions = {}): DCSolution {
  const graph = buildNetlist(project, options.closedButtons);
  const clampShorts = options.clampShorts ?? false;

  // Pass 1: Initial board power states (USB-powered boards active; non-USB boards wait for VIN check)
  const boardPowerInfo = new Map<string, BoardPowerInfo>();
  for (const part of project.parts) {
    if (!isBoardType(part.type)) continue;
    const def = getPartDef(part.type);
    const usbPowered = part.params.usbPowered !== false;
    boardPowerInfo.set(part.id, {
      powered: usbPowered,
      source: usbPowered ? "usb" : "unpowered",
      logicVoltage: def.logicVoltage ?? 5.0,
      gndNet: getBoardGndNet(part, graph),
    });
  }

  const pass1Data = collectSources(project, graph, boardPowerInfo, options, new Set());
  const pass1 = solvePass(graph, pass1Data.sources, pass1Data.resistors, pass1Data.leds, clampShorts);

  // Activate any non-USB boards whose VIN receives valid voltage sharing their GND domain
  for (const part of project.parts) {
    if (!isBoardType(part.type)) continue;
    const info = boardPowerInfo.get(part.id)!;
    if (info.powered) continue;
    const vinNet = graph.pinToNet.get(pinKey(part.id, "VIN"));
    if (!vinNet) continue;
    const vinV = pass1.netVoltages.get(vinNet);
    const vinDom = pass1.netGroundDomain.get(vinNet);
    const gndDom = pass1.netGroundDomain.get(info.gndNet);
    if (vinV !== null && vinV !== undefined && vinDom && vinDom === gndDom) {
      const gndV = pass1.netVoltages.get(info.gndNet) ?? 0;
      const diff = vinV - gndV;
      const minVin = part.type === "arduino-uno" ? 6.8 : 4.4;
      const maxVin = part.type === "arduino-uno" ? 12.2 : 5.6;
      if (diff >= minVin && diff <= maxVin) {
        info.powered = true;
        info.source = "vin";
      }
    }
  }

  // Pass 2: Determine which HC-SR04 sensors are powered so their 5V ECHO output can be modeled
  const pass2Pre = collectSources(project, graph, boardPowerInfo, options, new Set());
  const pass2 = solvePass(graph, pass2Pre.sources, pass2Pre.resistors, pass2Pre.leds, clampShorts);

  const poweredSensors = new Set<string>();
  for (const part of project.parts) {
    if (part.type !== "hc-sr04") continue;
    const vccNet = graph.pinToNet.get(pinKey(part.id, "VCC"));
    const gndNet = graph.pinToNet.get(pinKey(part.id, "GND"));
    if (!vccNet || !gndNet) continue;
    const vccV = pass2.netVoltages.get(vccNet);
    const gndV = pass2.netVoltages.get(gndNet);
    const vccDom = pass2.netGroundDomain.get(vccNet);
    const gndDom = pass2.netGroundDomain.get(gndNet);
    if (vccV !== null && vccV !== undefined && gndV !== null && gndV !== undefined && vccDom && vccDom === gndDom && vccV - gndV >= 3.0) {
      poweredSensors.add(part.id);
    }
  }

  // Pass 3a: Activate L298N onboard 5V regulators first so wires from drv:5V -> ENA/ENB/IN1-4 resolve cleanly
  const driverSources: VoltageSourceSpec[] = [];
  const reg5vSources: VoltageSourceSpec[] = [];
  const poweredL298ns: Array<{ part: PartInstance; vsDiff: number; gndNet: string; gndV: number; gndDom: string }> = [];
  const driverVsNets = new Map<string, string>();
  const existingPowerNets = new Set(pass2Pre.sources.filter((s) => s.kind === "power").map((s) => s.posNet));

  for (const part of project.parts) {
    if (part.type !== "l298n-driver") continue;
    const vsNet = graph.pinToNet.get(pinKey(part.id, "VS"));
    const gndNet = graph.pinToNet.get(pinKey(part.id, "GND"));
    if (!vsNet || !gndNet) continue;
    const vsV = pass2.netVoltages.get(vsNet);
    const gndV = pass2.netVoltages.get(gndNet);
    const vsDom = pass2.netGroundDomain.get(vsNet);
    const gndDom = pass2.netGroundDomain.get(gndNet);
    if (
      vsV === null ||
      vsV === undefined ||
      gndV === null ||
      gndV === undefined ||
      !vsDom ||
      vsDom !== gndDom
    ) {
      continue;
    }
    const vsDiff = vsV - gndV;
    if (vsDiff < 4.5) continue;
    driverVsNets.set(part.id, vsNet);
    poweredL298ns.push({ part, vsDiff, gndNet, gndV, gndDom });

    const reg5vNet = graph.pinToNet.get(pinKey(part.id, "5V"))!;
    if (part.params.reg5vEnabled !== false && vsDiff >= 6.8 && !existingPowerNets.has(reg5vNet)) {
      const regSrc: VoltageSourceSpec = {
        id: `${part.id}:5V`,
        label: `${part.label} 5V Reg`,
        kind: "driver",
        partId: part.id,
        pinId: "5V",
        posNet: reg5vNet,
        gndNet,
        voltage: 5.0,
        sourceResistanceOhms: 0,
      };
      reg5vSources.push(regSrc);
      driverSources.push(regSrc);
    }
  }

  // Re-solve logic nodes if any L298N 5V regulator is active so drv:5V -> ENA/IN1-4 works
  const logicPass =
    reg5vSources.length > 0
      ? solvePass(graph, [...pass2Pre.sources, ...reg5vSources], pass2Pre.resistors, pass2Pre.leds, clampShorts)
      : pass2;

  // Pass 3b: Evaluate L298N H-bridge outputs from resolved logic nodes
  for (const { part, vsDiff, gndNet } of poweredL298ns) {
    const gndV = logicPass.netVoltages.get(gndNet) ?? 0;
    const gndDom = logicPass.netGroundDomain.get(gndNet);
    if (!gndDom) continue;

    const readLogicHigh = (pinId: string): boolean => {
      const n = graph.pinToNet.get(pinKey(part.id, pinId));
      if (!n) return false;
      const dom = logicPass.netGroundDomain.get(n);
      if (!dom || dom !== gndDom) return false;
      const v = logicPass.netVoltages.get(n);
      return v !== null && v !== undefined && v - gndV >= 2.0;
    };

    const readEnableDuty = (pinId: string, jumperOn: boolean): number => {
      const n = graph.pinToNet.get(pinKey(part.id, pinId));
      if (!n) return 0;
      const pinsOnNet = graph.netToPins.get(n) ?? [];
      if (pinsOnNet.length <= 1) return jumperOn ? 1.0 : 0.0;
      const dom = logicPass.netGroundDomain.get(n);
      if (!dom || dom !== gndDom) return 0;
      // Prefer exact GPIO PWM duty when driven by a powered MCU OUTPUT pin (supports 3.3V ESP32 & 5V Uno equally)
      if (options.boardPinStates) {
        for (const pk of pinsOnNet) {
          const idx = pk.indexOf(":");
          if (idx <= 0) continue;
          const bId = pk.slice(0, idx);
          const pId = pk.slice(idx + 1);
          if (!boardPowerInfo.get(bId)?.powered) continue;
          const st = options.boardPinStates[bId]?.[pId];
          if (st?.mode === "OUTPUT" && Number.isFinite(st.pwmDuty)) {
            return Math.max(0, Math.min(1, st.pwmDuty));
          }
        }
      }
      const v = logicPass.netVoltages.get(n);
      return v !== null && v !== undefined && v - gndV >= 2.0 ? 1.0 : 0.0;
    };

    const channels: Array<{
      enPin: string;
      jumper: boolean;
      inA: string;
      inB: string;
      outA: string;
      outB: string;
    }> = [
      {
        enPin: "ENA",
        jumper: part.params.enaJumper !== false,
        inA: "IN1",
        inB: "IN2",
        outA: "OUT1",
        outB: "OUT2",
      },
      {
        enPin: "ENB",
        jumper: part.params.enbJumper !== false,
        inA: "IN3",
        inB: "IN4",
        outA: "OUT3",
        outB: "OUT4",
      },
    ];

    for (const ch of channels) {
      const duty = readEnableDuty(ch.enPin, ch.jumper);
      if (duty <= 0.02) continue;
      const hiA = readLogicHigh(ch.inA);
      const hiB = readLogicHigh(ch.inB);
      if (!hiA && !hiB) continue; // Coast (high-Z)

      const outANet = graph.pinToNet.get(pinKey(part.id, ch.outA))!;
      const outBNet = graph.pinToNet.get(pinKey(part.id, ch.outB))!;
      const vDrive = Math.max(0, vsDiff - 1.4) * duty;
      const vA = hiA && !hiB ? vDrive : 0;
      const vB = !hiA && hiB ? vDrive : 0;

      driverSources.push(
        {
          id: `${part.id}:${ch.outA}`,
          label: `${part.label} ${ch.outA}`,
          kind: "driver",
          partId: part.id,
          pinId: ch.outA,
          posNet: outANet,
          gndNet,
          voltage: vA,
          sourceResistanceOhms: 0,
        },
        {
          id: `${part.id}:${ch.outB}`,
          label: `${part.label} ${ch.outB}`,
          kind: "driver",
          partId: part.id,
          pinId: ch.outB,
          posNet: outBNet,
          gndNet,
          voltage: vB,
          sourceResistanceOhms: 0,
        }
      );
    }
  }

  // Pass 4 (final): Full solve including active powered sensor outputs and L298N H-bridge outputs
  const finalData = collectSources(project, graph, boardPowerInfo, options, poweredSensors);
  const allFinalSources = [...finalData.sources, ...driverSources];
  const finalPass = solvePass(graph, allFinalSources, finalData.resistors, finalData.leds, clampShorts);

  const pinVoltages: Record<string, number | null> = {};
  for (const [pk, netId] of graph.pinToNet.entries()) {
    pinVoltages[pk] = finalPass.netVoltages.get(netId) ?? null;
  }

  const gpioCurrentsMa = new Map<string, number>();
  const supplyCurrentsMa = new Map<string, number>();
  const driverCurrentsMa = new Map<string, number>();
  const driverChannelMaxMa = new Map<string, number>();

  for (const s of finalData.sources) {
    const ma = finalPass.sourceCurrentsMa.get(s.id) ?? 0;
    if (s.kind === "gpio") {
      gpioCurrentsMa.set(pinKey(s.partId, s.pinId), ma);
    } else if (s.kind === "power") {
      supplyCurrentsMa.set(s.partId, (supplyCurrentsMa.get(s.partId) ?? 0) + ma);
    }
  }

  // Aggregate L298N output currents and reflect motor draw back onto the upstream VS power supply
  for (const [driverId, vsNet] of driverVsNets.entries()) {
    const iOut1 = finalPass.sourceCurrentsMa.get(`${driverId}:OUT1`) ?? 0;
    const iOut2 = finalPass.sourceCurrentsMa.get(`${driverId}:OUT2`) ?? 0;
    const iOut3 = finalPass.sourceCurrentsMa.get(`${driverId}:OUT3`) ?? 0;
    const iOut4 = finalPass.sourceCurrentsMa.get(`${driverId}:OUT4`) ?? 0;
    const iChA = Math.max(iOut1, iOut2);
    const iChB = Math.max(iOut3, iOut4);
    const i5v = finalPass.sourceCurrentsMa.get(`${driverId}:5V`) ?? 0;
    const totalMa = iChA + iChB + i5v;
    driverCurrentsMa.set(driverId, totalMa);
    driverChannelMaxMa.set(driverId, Math.max(iChA, iChB));
    if (totalMa > 0) {
      for (const s of finalData.sources) {
        if (s.kind === "power" && s.posNet === vsNet) {
          supplyCurrentsMa.set(s.partId, (supplyCurrentsMa.get(s.partId) ?? 0) + totalMa);
          break;
        }
      }
    }
  }

  return {
    graph,
    netVoltages: finalPass.netVoltages,
    netGroundDomain: finalPass.netGroundDomain,
    pinVoltages,
    ledCurrentsMa: finalPass.ledCurrentsMa,
    gpioCurrentsMa,
    supplyCurrentsMa,
    driverCurrentsMa,
    driverChannelMaxMa,
    boardPowerInfo,
    shortedNets: finalPass.shortedNets,
    conflicts: finalPass.conflicts,
    crossDomainBridges: finalPass.crossDomainBridges,
  };
}
