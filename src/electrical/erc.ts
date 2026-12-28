import { getPartDef, isBoardType, parsePinKey, pinKey } from "../catalog/parts";
import type {
  BoardPowerSummary,
  CircuitProject,
  ComponentElectricalState,
  DiagnosticCode,
  DiagnosticSeverity,
  ElectricalDiagnostic,
  ElectricalReport,
  NetSummary,
  PartInstance,
} from "../types/circuit";
import { solveCircuitDC, type SolveOptions } from "./solver";

function findWiresTouchingPins(project: CircuitProject, pinKeys: string[]): string[] {
  const set = new Set(pinKeys);
  return project.wires.filter((w) => set.has(w.from) || set.has(w.to)).map((w) => w.id);
}

function getNetWires(netId: string, netWires: Map<string, string[]>): string[] {
  return netWires.get(netId) ?? [];
}

function labelNet(netId: string, pins: string[], partsById: Map<string, PartInstance>): string {
  for (const pk of pins) {
    const { partId, pinId } = parsePinKey(pk);
    const p = partsById.get(partId);
    if (!p) continue;
    if (pinId.startsWith("GND") || pinId === "5V" || pinId === "3.3V" || pinId === "3V3" || pinId === "VCC") {
      return `${p.label}:${pinId}`;
    }
  }
  const first = pins[0];
  if (first) {
    const { partId, pinId } = parsePinKey(first);
    const p = partsById.get(partId);
    if (p) return `${p.label}:${pinId}`;
  }
  return netId;
}

export function evaluateCircuit(project: CircuitProject, options: SolveOptions = {}): ElectricalReport {
  const sol = solveCircuitDC(project, options);
  const { graph } = sol;
  const diagnostics: ElectricalDiagnostic[] = [];
  let diagCounter = 1;

  const pushDiag = (
    severity: DiagnosticSeverity,
    code: DiagnosticCode,
    title: string,
    detail: string,
    fixHint: string,
    partIds: string[],
    pinKeys: string[],
    wireIds?: string[]
  ) => {
    const uniqueParts = Array.from(new Set(partIds));
    const uniquePins = Array.from(new Set(pinKeys));
    const uniqueWires = Array.from(new Set(wireIds ?? findWiresTouchingPins(project, uniquePins)));
    diagnostics.push({
      id: `diag-${diagCounter++}`,
      severity,
      code,
      title,
      detail,
      fixHint,
      partIds: uniqueParts,
      pinKeys: uniquePins,
      wireIds: uniqueWires,
    });
  };

  // 1 & 7. SHORT_CIRCUIT and PIN_CONFLICT from solver
  for (const c of sol.conflicts) {
    if (c.kind === "short") {
      pushDiag(
        "error",
        "SHORT_CIRCUIT",
        "Direct short circuit detected",
        c.detail,
        "Remove the wire bridging power to GND or insert an appropriate load/resistor.",
        c.partIds,
        c.pinKeys,
        getNetWires(c.netId, graph.netWires)
      );
    } else {
      pushDiag(
        "error",
        "PIN_CONFLICT",
        "Conflicting GPIO output drivers",
        c.detail,
        "Ensure only one pin drives this net as OUTPUT, or separate the pins onto distinct nets.",
        c.partIds,
        c.pinKeys,
        getNetWires(c.netId, graph.netWires)
      );
    }
  }

  // Helper: net voltage relative to a part's own ground if connected in the same domain
  const getPartGndInfo = (part: PartInstance): { gndKey: string; gndNet: string; gndDom: string | null; gndV: number | null } | null => {
    const def = getPartDef(part.type);
    const gndPin = def.pins.find((p) => p.role === "ground");
    if (!gndPin) return null;
    const gndKey = pinKey(part.id, gndPin.id);
    const gndNet = graph.pinToNet.get(gndKey)!;
    return {
      gndKey,
      gndNet,
      gndDom: sol.netGroundDomain.get(gndNet) ?? null,
      gndV: sol.netVoltages.get(gndNet) ?? null,
    };
  };

  // 2. OVER_VOLTAGE on all pins with maxVoltage
  for (const part of project.parts) {
    const def = getPartDef(part.type);
    const gndInfo = getPartGndInfo(part);
    for (const pin of def.pins) {
      if (pin.maxVoltage === undefined) continue;
      // Skip power-out pins that are themselves sources unless driven higher externally
      const pk = pinKey(part.id, pin.id);
      const netId = graph.pinToNet.get(pk)!;
      const v = sol.netVoltages.get(netId);
      if (v === null || v === undefined) continue;
      const netDom = sol.netGroundDomain.get(netId);
      // If part has its own ground in the same domain, measure relative to it
      let relV = v;
      if (gndInfo && gndInfo.gndDom && netDom === gndInfo.gndDom && gndInfo.gndV !== null) {
        relV = v - gndInfo.gndV;
      } else if (gndInfo && gndInfo.gndDom && netDom && gndInfo.gndDom !== netDom) {
        // Different isolated ground domains -> handled by MISSING_GROUND
        continue;
      }

      if (relV > pin.maxVoltage + 0.05) {
        const isEspGpio = part.type === "esp32-devkit" && pin.role === "gpio";
        pushDiag(
          "error",
          "OVER_VOLTAGE",
          `Over-voltage on ${part.label} ${pin.id}`,
          `${part.label} pin ${pin.id} receives ${relV.toFixed(2)}V, exceeding its ${pin.maxVoltage.toFixed(1)}V maximum rating.`,
          isEspGpio
            ? "Use a resistor voltage divider (such as 1k + 2k to GND) or level shifter to step 5V down to 3.3V."
            : `Reduce the supply or signal voltage to <= ${pin.maxVoltage.toFixed(1)}V.`,
          [part.id],
          [pk],
          getNetWires(netId, graph.netWires)
        );
      }
    }
  }

  const componentStates: Record<string, ComponentElectricalState> = {};

  // 3, 4, 5, 6. Per-component electrical checks (LEDs, polarized peripherals, sensors)
  for (const part of project.parts) {
    if (part.type === "led") {
      const aKey = pinKey(part.id, "ANODE");
      const cKey = pinKey(part.id, "CATHODE");
      const aNet = graph.pinToNet.get(aKey)!;
      const cNet = graph.pinToNet.get(cKey)!;
      const va = sol.netVoltages.get(aNet);
      const vc = sol.netVoltages.get(cNet);
      const aDom = sol.netGroundDomain.get(aNet);
      const cDom = sol.netGroundDomain.get(cNet);
      const currentMa = sol.ledCurrentsMa.get(part.id) ?? 0;

      let burnedOut = false;
      if (va !== null && va !== undefined && vc !== null && vc !== undefined && aDom && aDom === cDom) {
        if (va - vc < -0.5) {
          pushDiag(
            "error",
            "REVERSE_POLARITY",
            `Reverse polarity on ${part.label}`,
            `${part.label} cathode (${vc.toFixed(2)}V) is higher than anode (${va.toFixed(2)}V).`,
            "Swap the LED ANODE (+) and CATHODE (-) connections.",
            [part.id],
            [aKey, cKey]
          );
        }
      } else if (va !== null && va !== undefined && va > 0.5 && (vc === null || vc === undefined || aDom !== cDom)) {
        pushDiag(
          "warning",
          "MISSING_GROUND",
          `${part.label} has no ground return path`,
          `${part.label} anode is at ${va.toFixed(2)}V, but its cathode has no path back to the supply GND.`,
          "Wire the LED cathode (via a 220-330 ohm resistor) to GND.",
          [part.id],
          [aKey, cKey]
        );
      }

      if (currentMa > 25) {
        burnedOut = true;
        pushDiag(
          "error",
          "LED_OVER_CURRENT",
          `${part.label} over-current (${currentMa.toFixed(0)} mA)`,
          `${part.label} draws ${currentMa.toFixed(1)} mA, exceeding its 25 mA burnout limit.`,
          "Add a 220 ohm or 330 ohm current-limiting resistor in series with the LED.",
          [part.id],
          [aKey, cKey]
        );
      }

      componentStates[part.id] = {
        partId: part.id,
        powered: currentMa > 0.2 && !burnedOut,
        currentMa,
        brightness: burnedOut ? 0 : Math.min(1, currentMa / 15),
        burnedOut,
      };
      continue;
    }

    if (
      part.type === "servo-sg90" ||
      part.type === "servo-mg996r" ||
      part.type === "robot-arm-4dof" ||
      part.type === "pca9685-driver" ||
      part.type === "oled-ssd1306" ||
      part.type === "hc-sr04" ||
      part.type === "dht22" ||
      part.type === "buzzer"
    ) {
      const posPinId = part.type === "buzzer" ? "POS" : "VCC";
      const negPinId = part.type === "buzzer" ? "NEG" : "GND";
      const posPinDef = getPartDef(part.type).pins.find((p) => p.id === posPinId)!;
      const posKey = pinKey(part.id, posPinId);
      const negKey = pinKey(part.id, negPinId);
      const posNet = graph.pinToNet.get(posKey)!;
      const negNet = graph.pinToNet.get(negKey)!;
      const vp = sol.netVoltages.get(posNet);
      const vn = sol.netVoltages.get(negNet);
      const pDom = sol.netGroundDomain.get(posNet);
      const nDom = sol.netGroundDomain.get(negNet);

      const posWired = graph.netToPins.get(posNet)!.length > 1;
      const negWired = graph.netToPins.get(negNet)!.length > 1;

      if (vp !== null && vp !== undefined && vp > 0.5 && (!negWired || vn === null || vn === undefined || pDom !== nDom)) {
        pushDiag(
          "warning",
          "MISSING_GROUND",
          `${part.label} missing common ground`,
          `${part.label} ${posPinId} is powered at ${vp.toFixed(2)}V, but ${negPinId} does not share a GND return with the power source.`,
          `Connect ${part.label} ${negPinId} to the supply or board GND.`,
          [part.id],
          [posKey, negKey]
        );
        componentStates[part.id] = { partId: part.id, powered: false, vccVoltage: vp, currentMa: 0 };
        continue;
      }

      if (vp !== null && vp !== undefined && vn !== null && vn !== undefined && pDom && pDom === nDom) {
        const diff = vp - vn;
        if (diff < -0.5) {
          pushDiag(
            "error",
            "REVERSE_POLARITY",
            `Reverse polarity on ${part.label}`,
            `${part.label} ${negPinId} (${vn.toFixed(2)}V) is higher than ${posPinId} (${vp.toFixed(2)}V).`,
            `Swap the ${posPinId} and ${negPinId} wires on ${part.label}.`,
            [part.id],
            [posKey, negKey]
          );
          componentStates[part.id] = { partId: part.id, powered: false, vccVoltage: diff, currentMa: 0 };
          continue;
        }

        if (posWired && diff > 0.5 && posPinDef.minVoltage !== undefined && diff < posPinDef.minVoltage - 0.05) {
          pushDiag(
            "warning",
            "UNDER_VOLTAGE",
            `Under-voltage on ${part.label}`,
            `${part.label} ${posPinId} receives ${diff.toFixed(2)}V, below its ${posPinDef.minVoltage.toFixed(1)}V minimum.`,
            `Power ${part.label} from a ${posPinDef.nominalVoltage ?? posPinDef.minVoltage}V rail (such as 5V or VIN).`,
            [part.id],
            [posKey]
          );
        }

        const powered = diff >= (posPinDef.minVoltage ? posPinDef.minVoltage - 1.5 : 2.5);
        const estCurrent =
          !powered
            ? 0
            : part.type === "servo-sg90"
            ? 45
            : part.type === "servo-mg996r"
            ? 180
            : part.type === "robot-arm-4dof"
            ? 260
            : part.type === "pca9685-driver"
            ? 10
            : part.type === "oled-ssd1306"
            ? 18
            : part.type === "hc-sr04"
            ? 15
            : part.type === "dht22"
            ? 2
            : 12;

        componentStates[part.id] = {
          partId: part.id,
          powered,
          vccVoltage: diff,
          currentMa: estCurrent,
          active: part.type === "buzzer" ? diff >= 2.5 : powered,
        };
      } else {
        componentStates[part.id] = { partId: part.id, powered: false, currentMa: 0 };
      }

      // 9. Static I2C pin check for OLED and PCA9685
      if (part.type === "oled-ssd1306" || part.type === "pca9685-driver") {
        for (const [i2cPin, requiredCap] of [
          ["SDA", "i2c-sda"],
          ["SCL", "i2c-scl"],
        ] as const) {
          const i2cKey = pinKey(part.id, i2cPin);
          const netId = graph.pinToNet.get(i2cKey)!;
          const netPins = graph.netToPins.get(netId) ?? [];
          for (const otherKey of netPins) {
            if (otherKey === i2cKey) continue;
            const { partId: otherId, pinId: otherPinId } = parsePinKey(otherKey);
            const otherPart = graph.partsById.get(otherId);
            if (!otherPart || !isBoardType(otherPart.type)) continue;
            const otherDef = getPartDef(otherPart.type).pins.find((p) => p.id === otherPinId);
            if (otherDef && !otherDef.capabilities.includes(requiredCap)) {
              const expectedHint =
                otherPart.type === "arduino-uno"
                  ? i2cPin === "SDA"
                    ? "A4/SDA"
                    : "A5/SCL"
                  : i2cPin === "SDA"
                  ? "GPIO21/SDA"
                  : "GPIO22/SCL";
              pushDiag(
                "warning",
                "UNSUPPORTED_PIN_MODE",
                `I2C ${i2cPin} wired to non-I2C pin ${otherPart.label}:${otherPinId}`,
                `${part.label} ${i2cPin} is connected to ${otherPart.label} ${otherPinId}, which does not carry hardware I2C ${i2cPin}.`,
                `Rewire ${part.label} ${i2cPin} to ${otherPart.label} ${expectedHint}.`,
                [part.id, otherPart.id],
                [i2cKey, otherKey],
                getNetWires(netId, graph.netWires)
              );
            }
          }
        }
      }

      // Optional V+ servo rail validation on PCA9685
      if (part.type === "pca9685-driver") {
        const vPlusKey = pinKey(part.id, "V+");
        const vPlusNet = graph.pinToNet.get(vPlusKey)!;
        if ((graph.netToPins.get(vPlusNet)?.length ?? 0) > 1) {
          const vPlus = sol.netVoltages.get(vPlusNet);
          const vPlusDom = sol.netGroundDomain.get(vPlusNet);
          if (vPlus !== null && vPlus !== undefined && vn !== null && vn !== undefined && vPlusDom && vPlusDom === nDom) {
            const diff = vPlus - vn;
            if (diff < -0.5) {
              pushDiag(
                "error",
                "REVERSE_POLARITY",
                `Reverse polarity on ${part.label} V+`,
                `${part.label} V+ (${vPlus.toFixed(2)}V) is below GND (${vn.toFixed(2)}V).`,
                `Swap the V+ and GND_V wires on ${part.label}.`,
                [part.id],
                [vPlusKey, negKey]
              );
            } else if (diff > 0.5 && diff < 4.75) {
              pushDiag(
                "warning",
                "UNDER_VOLTAGE",
                `Under-voltage on ${part.label} V+`,
                `${part.label} V+ receives ${diff.toFixed(2)}V, below its 4.8V servo rail minimum.`,
                `Supply 5V-6V to ${part.label} V+.`,
                [part.id],
                [vPlusKey]
              );
            }
          }
        }
      }
      continue;
    }

    if (part.type === "dc-motor-wheel") {
      const ohms = Math.max(5, Number(part.params.resistanceOhms ?? 30));
      const pKey = pinKey(part.id, "M+");
      const mKey = pinKey(part.id, "M-");
      const pNet = graph.pinToNet.get(pKey)!;
      const mNet = graph.pinToNet.get(mKey)!;
      const vp = sol.netVoltages.get(pNet);
      const vm = sol.netVoltages.get(mNet);
      const pDom = sol.netGroundDomain.get(pNet);
      const mDom = sol.netGroundDomain.get(mNet);

      if (vp !== null && vp !== undefined && vm !== null && vm !== undefined && pDom && pDom === mDom) {
        const vDiff = vp - vm;
        const absV = Math.abs(vDiff);
        const currentMa = (absV / ohms) * 1000;
        if (absV > 12.2) {
          pushDiag(
            "error",
            "OVER_VOLTAGE",
            `Over-voltage on ${part.label}`,
            `${part.label} receives ${absV.toFixed(2)}V, exceeding its 12V maximum rating.`,
            "Lower the motor supply voltage to 6V-9V.",
            [part.id],
            [pKey, mKey]
          );
        }
        componentStates[part.id] = {
          partId: part.id,
          powered: absV >= 1.2,
          vccVoltage: Number(vDiff.toFixed(2)),
          currentMa: Number(currentMa.toFixed(1)),
          active: absV >= 1.2,
        };
      } else {
        const oneSideDriven =
          (vp !== null && vp !== undefined && Math.abs(vp) > 0.5) ||
          (vm !== null && vm !== undefined && Math.abs(vm) > 0.5);
        if (oneSideDriven) {
          pushDiag(
            "warning",
            "MISSING_GROUND",
            `${part.label} missing return path`,
            `${part.label} has voltage on one terminal without a closed return path on the other terminal.`,
            `Connect both ${part.label} M+ and M- to an L298N channel (OUT1/OUT2 or OUT3/OUT4) or a supply.`,
            [part.id],
            [pKey, mKey]
          );
        }
        componentStates[part.id] = { partId: part.id, powered: false, vccVoltage: 0, currentMa: 0, active: false };
      }
      continue;
    }

    if (part.type === "l298n-driver") {
      const vsKey = pinKey(part.id, "VS");
      const gndKey = pinKey(part.id, "GND");
      const vsNet = graph.pinToNet.get(vsKey)!;
      const gndNet = graph.pinToNet.get(gndKey)!;
      const vsV = sol.netVoltages.get(vsNet);
      const gndV = sol.netVoltages.get(gndNet);
      const vsDom = sol.netGroundDomain.get(vsNet);
      const gndDom = sol.netGroundDomain.get(gndNet);
      const vsWired = (graph.netToPins.get(vsNet)?.length ?? 0) > 1;
      const gndWired = (graph.netToPins.get(gndNet)?.length ?? 0) > 1;

      if (vsV !== null && vsV !== undefined && vsV > 0.5 && (!gndWired || gndV === null || gndV === undefined || vsDom !== gndDom)) {
        pushDiag(
          "warning",
          "MISSING_GROUND",
          `${part.label} missing common ground`,
          `${part.label} 12V (VS) is at ${vsV.toFixed(2)}V, but GND does not share a return with the motor supply.`,
          `Connect ${part.label} GND to your motor power supply GND.`,
          [part.id],
          [vsKey, gndKey]
        );
        componentStates[part.id] = { partId: part.id, powered: false, vccVoltage: vsV, currentMa: 0 };
        continue;
      }

      // Check logic control pins against L298N GND domain (catches missing Uno/ESP32 <-> L298N common GND)
      const logicPins = ["ENA", "IN1", "IN2", "IN3", "IN4", "ENB"];
      let logicMissingGnd = false;
      for (const lPin of logicPins) {
        const lKey = pinKey(part.id, lPin);
        const lNet = graph.pinToNet.get(lKey)!;
        if ((graph.netToPins.get(lNet)?.length ?? 0) <= 1) continue;
        const lDom = sol.netGroundDomain.get(lNet);
        const lV = sol.netVoltages.get(lNet);
        if (lDom && gndDom && lDom !== gndDom) {
          logicMissingGnd = true;
          pushDiag(
            "warning",
            "MISSING_GROUND",
            `${part.label} logic missing common GND`,
            `${part.label} ${lPin} is wired to a controller whose GND is not connected to ${part.label} GND.`,
            `Connect a GND wire between your microcontroller GND and ${part.label} GND.`,
            [part.id],
            [lKey, gndKey],
            getNetWires(lNet, graph.netWires)
          );
          break;
        }
        if (!gndDom && lV !== null && lV !== undefined && lV > 0.5) {
          logicMissingGnd = true;
          pushDiag(
            "warning",
            "MISSING_GROUND",
            `${part.label} missing GND reference`,
            `${part.label} ${lPin} receives ${lV.toFixed(2)}V while ${part.label} GND is floating.`,
            `Connect ${part.label} GND to both your power supply GND and controller GND.`,
            [part.id],
            [lKey, gndKey]
          );
          break;
        }
      }

      if (vsV !== null && vsV !== undefined && gndV !== null && gndV !== undefined && vsDom && vsDom === gndDom) {
        const diff = vsV - gndV;
        if (diff < -0.5) {
          pushDiag(
            "error",
            "REVERSE_POLARITY",
            `Reverse polarity on ${part.label}`,
            `${part.label} GND (${gndV.toFixed(2)}V) is higher than 12V/VS (${vsV.toFixed(2)}V).`,
            `Swap the VS (12V) and GND wires on ${part.label}.`,
            [part.id],
            [vsKey, gndKey]
          );
          componentStates[part.id] = { partId: part.id, powered: false, vccVoltage: diff, currentMa: 0 };
          continue;
        }
        if (vsWired && diff > 0.5 && diff < 4.95) {
          pushDiag(
            "warning",
            "UNDER_VOLTAGE",
            `Under-voltage on ${part.label}`,
            `${part.label} 12V (VS) receives ${diff.toFixed(2)}V, below its 5.0V minimum.`,
            `Power ${part.label} VS from a 6V-12V DC supply.`,
            [part.id],
            [vsKey]
          );
        }
        const totalMa = sol.driverCurrentsMa.get(part.id) ?? 0;
        const maxChMa = sol.driverChannelMaxMa.get(part.id) ?? 0;
        const overloaded = maxChMa > 2000 || totalMa > 4000;
        if (overloaded) {
          pushDiag(
            "warning",
            "BOARD_CURRENT_LIMIT",
            `${part.label} output current limit exceeded`,
            `${part.label} output current reached ${Math.max(maxChMa, totalMa).toFixed(0)} mA (rated 2000 mA/ch, 4000 mA total).`,
            "Reduce motor supply voltage or motor load current.",
            [part.id],
            [vsKey]
          );
        }
        componentStates[part.id] = {
          partId: part.id,
          powered: diff >= 4.5,
          vccVoltage: Number(diff.toFixed(2)),
          currentMa: Number(totalMa.toFixed(1)),
          overloaded,
          active: diff >= 4.5 && !logicMissingGnd && totalMa > 0.5,
        };
      } else {
        componentStates[part.id] = { partId: part.id, powered: false, currentMa: 0 };
      }
      continue;
    }

    if (part.type === "resistor") {
      const ohms = Math.max(0.1, Number(part.params.ohms ?? 220));
      const aNet = graph.pinToNet.get(pinKey(part.id, "A"))!;
      const bNet = graph.pinToNet.get(pinKey(part.id, "B"))!;
      const va = sol.netVoltages.get(aNet);
      const vb = sol.netVoltages.get(bNet);
      const aDom = sol.netGroundDomain.get(aNet);
      const bDom = sol.netGroundDomain.get(bNet);
      let currentMa = 0;
      let powerMw = 0;
      if (va !== null && va !== undefined && vb !== null && vb !== undefined && aDom && aDom === bDom) {
        const dv = Math.abs(va - vb);
        currentMa = (dv / ohms) * 1000;
        powerMw = ((dv * dv) / ohms) * 1000;
      }
      componentStates[part.id] = {
        partId: part.id,
        powered: currentMa > 0.05,
        currentMa: Number(currentMa.toFixed(2)),
        powerMw: Number(powerMw.toFixed(1)),
        overloaded: powerMw > 250,
      };
      continue;
    }

    if (part.type === "dc-supply") {
      const enabled = options.supplyEnabled?.[part.id] ?? part.params.enabled !== false;
      const maxCurrentMa = Math.max(10, Number(part.params.maxCurrentMa ?? 1000));
      const currentMa = enabled ? sol.supplyCurrentsMa.get(part.id) ?? 0 : 0;
      const overloaded = enabled && currentMa > maxCurrentMa;
      if (overloaded) {
        pushDiag(
          "warning",
          "BOARD_CURRENT_LIMIT",
          `${part.label} current limit reached (${currentMa.toFixed(0)} mA)`,
          `${part.label} load draws ${currentMa.toFixed(1)} mA, exceeding its ${maxCurrentMa} mA limit (CC foldback).`,
          "Increase the supply current limit or increase load resistance.",
          [part.id],
          [pinKey(part.id, "VCC")]
        );
      }
      componentStates[part.id] = {
        partId: part.id,
        powered: enabled,
        vccVoltage: enabled ? Number(part.params.voltage ?? 5) : 0,
        currentMa: Number(currentMa.toFixed(1)),
        overloaded,
      };
    }
  }

  // 6b. Cross-supply / cross-board wiring without common GND (boards AND DC supplies, direct OR passive-bridged)
  const boards = project.parts.filter((p) => isBoardType(p.type));
  const powerSources = project.parts.filter((p) => isBoardType(p.type) || p.type === "dc-supply");
  const getSourceGndNet = (p: PartInstance): string | undefined =>
    graph.pinToNet.get(pinKey(p.id, p.type === "dc-supply" ? "GND" : "GND1"));

  const bridgedPairs = new Set<string>();
  for (const br of sol.crossDomainBridges) {
    bridgedPairs.add(`${br.gndA}|${br.gndB}`);
    bridgedPairs.add(`${br.gndB}|${br.gndA}`);
  }

  for (let i = 0; i < powerSources.length; i++) {
    for (let j = i + 1; j < powerSources.length; j++) {
      const s1 = powerSources[i]!;
      const s2 = powerSources[j]!;
      const g1 = getSourceGndNet(s1);
      const g2 = getSourceGndNet(s2);
      if (!g1 || !g2 || g1 === g2) continue;

      let sharedNetId: string | null = null;
      let sharedPins: string[] = [];
      for (const [netId, pins] of graph.netToPins.entries()) {
        const p1 = pins.find((pk) => parsePinKey(pk).partId === s1.id);
        const p2 = pins.find((pk) => parsePinKey(pk).partId === s2.id);
        if (p1 && p2) {
          sharedNetId = netId;
          sharedPins = [p1, p2];
          break;
        }
      }

      if (sharedNetId || bridgedPairs.has(`${g1}|${g2}`)) {
        pushDiag(
          "warning",
          "MISSING_GROUND",
          `No shared GND between ${s1.label} and ${s2.label}`,
          `${s1.label} and ${s2.label} are electrically linked without a common GND reference wire.`,
          `Connect a wire between ${s1.label} GND and ${s2.label} GND.`,
          [s1.id, s2.id],
          sharedPins,
          sharedNetId ? getNetWires(sharedNetId, graph.netWires) : undefined
        );
      }
    }
  }

  // 8. BOARD_CURRENT_LIMIT & per-board power summaries (including ESP32 radio draw)
  const boardPower: Record<string, BoardPowerSummary> = {};
  for (const board of boards) {
    const def = getPartDef(board.type);
    const pInfo = sol.boardPowerInfo.get(board.id)!;
    let gpioCurrentMa = 0;

    for (const pin of def.pins) {
      if (pin.role !== "gpio" && pin.role !== "analog") continue;
      const pk = pinKey(board.id, pin.id);
      const ma = sol.gpioCurrentsMa.get(pk) ?? 0;
      gpioCurrentMa += ma;
      if (def.maxPinCurrentMa && ma > def.maxPinCurrentMa) {
        pushDiag(
          "error",
          "BOARD_CURRENT_LIMIT",
          `GPIO over-current on ${board.label} ${pin.id}`,
          `${board.label} ${pin.id} draws ${ma.toFixed(1)} mA, exceeding the ${def.maxPinCurrentMa} mA per-pin limit.`,
          "Add a series resistor or drive high-current loads through a driver/external supply.",
          [board.id],
          [pk]
        );
      }
    }

    let radioCurrentMa = 0;
    if (board.type === "esp32-devkit" && pInfo.powered) {
      const radio = options.radioActivity?.[board.id];
      if (radio?.wifiActive) radioCurrentMa += def.wifiCurrentMa ?? 80;
      if (radio?.btActive) radioCurrentMa += def.btCurrentMa ?? 35;
    }

    const maxGpio = def.maxBoardCurrentMa ?? 200;
    if (gpioCurrentMa > maxGpio) {
      pushDiag(
        "warning",
        "BOARD_CURRENT_LIMIT",
        `${board.label} total GPIO current high`,
        `${board.label} total GPIO current is ${gpioCurrentMa.toFixed(1)} mA (limit ${maxGpio} mA).`,
        "Move heavy loads to an external 5V DC supply with a shared GND.",
        [board.id],
        []
      );
    }

    // Check VIN under-voltage or missing common ground when USB power is off
    if (board.params.usbPowered === false && !pInfo.powered) {
      const vinKey = pinKey(board.id, "VIN");
      const vinNet = graph.pinToNet.get(vinKey)!;
      const vinV = sol.netVoltages.get(vinNet);
      const vinDom = sol.netGroundDomain.get(vinNet);
      const gndDom = sol.netGroundDomain.get(pInfo.gndNet);
      if (vinV !== null && vinV !== undefined && vinV > 0.5) {
        if (!vinDom || vinDom !== gndDom) {
          // Isolated supply wired to VIN without common GND (already covered by rule 6b if paired with a source,
          // emit here if no rule 6b diagnostic already flagged this board)
          const alreadyFlagged = diagnostics.some(
            (d) => d.code === "MISSING_GROUND" && d.partIds.includes(board.id)
          );
          if (!alreadyFlagged) {
            pushDiag(
              "warning",
              "MISSING_GROUND",
              `${board.label} VIN missing common ground`,
              `${board.label} VIN is wired to a ${vinV.toFixed(2)}V source, but ${board.label} GND is not connected to that source's GND.`,
              `Connect ${board.label} GND to the power supply GND.`,
              [board.id],
              [vinKey]
            );
          }
        } else {
          const minVin = board.type === "arduino-uno" ? 7.0 : 4.5;
          if (vinV < minVin - 0.05) {
            pushDiag(
              "warning",
              "UNDER_VOLTAGE",
              `${board.label} VIN voltage too low`,
              `${board.label} has USB power off and VIN is ${vinV.toFixed(2)}V (needs at least ${minVin}V).`,
              `Enable USB power on ${board.label} or supply ${minVin}V+ to VIN with common GND.`,
              [board.id],
              [vinKey]
            );
          }
        }
      }
    }

    boardPower[board.id] = {
      boardId: board.id,
      label: board.label,
      powered: pInfo.powered,
      source: pInfo.source,
      logicVoltage: pInfo.logicVoltage,
      gpioCurrentMa: Number(gpioCurrentMa.toFixed(1)),
      radioCurrentMa,
      totalCurrentMa: Number((gpioCurrentMa + radioCurrentMa).toFixed(1)),
      maxGpioCurrentMa: maxGpio,
    };

    componentStates[board.id] = {
      partId: board.id,
      powered: pInfo.powered,
      vccVoltage: pInfo.logicVoltage,
      currentMa: Number((gpioCurrentMa + radioCurrentMa).toFixed(1)),
    };
  }

  // Merge any dynamic runtime diagnostics (e.g., input-only writes, analogWrite on non-PWM pin)
  if (options.dynamicDiagnostics) {
    for (const d of options.dynamicDiagnostics) {
      diagnostics.push({ ...d, id: `diag-${diagCounter++}` });
    }
  }

  // Build NetSummary list (only wired/multi-pin nets or driven nets)
  const nets: NetSummary[] = [];
  for (const [netId, pins] of graph.netToPins.entries()) {
    const wires = graph.netWires.get(netId) ?? [];
    if (wires.length === 0 && pins.length <= 1) continue;
    const v = sol.netVoltages.get(netId) ?? null;
    nets.push({
      id: netId,
      label: labelNet(netId, pins, graph.partsById),
      voltage: v,
      floating: v === null,
      shorted: sol.shortedNets.has(netId),
      pinKeys: pins,
    });
  }

  return {
    diagnostics,
    pinVoltages: sol.pinVoltages,
    nets,
    componentStates,
    boardPower,
    shortedNets: Array.from(sol.shortedNets),
  };
}
