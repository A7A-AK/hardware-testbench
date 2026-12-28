import { getBreadboardInternalEdges, getPartDef, isBoardType, parsePinKey, pinKey } from "../catalog/parts";
import type { CircuitProject, PartInstance } from "../types/circuit";

export interface NetlistGraph {
  pinToNet: Map<string, string>;
  netToPins: Map<string, string[]>;
  netWires: Map<string, string[]>;
  partsById: Map<string, PartInstance>;
}

class UnionFind {
  private parent = new Map<string, string>();

  add(x: string): void {
    if (!this.parent.has(x)) {
      this.parent.set(x, x);
    }
  }

  find(x: string): string {
    this.add(x);
    let root = x;
    while (this.parent.get(root) !== root) {
      root = this.parent.get(root)!;
    }
    let curr = x;
    while (curr !== root) {
      const next = this.parent.get(curr)!;
      this.parent.set(curr, root);
      curr = next;
    }
    return root;
  }

  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) {
      if (ra < rb) {
        this.parent.set(rb, ra);
      } else {
        this.parent.set(ra, rb);
      }
    }
  }
}

export function buildNetlist(project: CircuitProject, closedButtons?: Set<string>): NetlistGraph {
  const uf = new UnionFind();
  const partsById = new Map<string, PartInstance>();

  for (const part of project.parts) {
    partsById.set(part.id, part);
    const def = getPartDef(part.type);
    for (const pin of def.pins) {
      uf.add(pinKey(part.id, pin.id));
    }

    // Internal PCB ground plane connects all GND pins on boards and PCA9685 driver
    if (isBoardType(part.type) || part.type === "pca9685-driver") {
      const gndPins = def.pins.filter((p) => p.role === "ground");
      for (let i = 1; i < gndPins.length; i++) {
        uf.union(pinKey(part.id, gndPins[0]!.id), pinKey(part.id, gndPins[i]!.id));
      }
    }

    // Half-size breadboard internal terminal strips and power rails
    if (part.type === "breadboard-half") {
      for (const [a, b] of getBreadboardInternalEdges(part.id)) {
        uf.union(a, b);
      }
    }

    // Closed momentary push buttons bridge A and B
    if (part.type === "push-button" && closedButtons?.has(part.id)) {
      uf.union(pinKey(part.id, "A"), pinKey(part.id, "B"));
    }
  }

  for (const wire of project.wires) {
    uf.union(wire.from, wire.to);
  }

  const rootToNetId = new Map<string, string>();
  const pinToNet = new Map<string, string>();
  const netToPins = new Map<string, string[]>();
  const netWires = new Map<string, string[]>();
  let nextIdx = 1;

  for (const part of project.parts) {
    const def = getPartDef(part.type);
    for (const pin of def.pins) {
      const key = pinKey(part.id, pin.id);
      const root = uf.find(key);
      let netId = rootToNetId.get(root);
      if (!netId) {
        netId = `N${nextIdx++}`;
        rootToNetId.set(root, netId);
        netToPins.set(netId, []);
        netWires.set(netId, []);
      }
      pinToNet.set(key, netId);
      netToPins.get(netId)!.push(key);
    }
  }

  for (const wire of project.wires) {
    const netId = pinToNet.get(wire.from);
    if (netId) {
      netWires.get(netId)!.push(wire.id);
    }
  }

  return { pinToNet, netToPins, netWires, partsById };
}

/**
 * Traces whether a digital signal can reach from startPinKey to targetPartId:targetPinId
 * either directly on the same net or through passive series/divider resistors (avoiding power/ground rails).
 */
export function traceDigitalSignal(
  project: CircuitProject,
  graph: NetlistGraph,
  startPinKey: string,
  targetPartId: string,
  targetPinId: string
): boolean {
  const startNet = graph.pinToNet.get(startPinKey);
  const targetNet = graph.pinToNet.get(pinKey(targetPartId, targetPinId));
  if (!startNet || !targetNet) return false;
  if (startNet === targetNet) return true;

  // Identify stiff power/ground rail nets that we should not cross when tracing a signal
  const railNets = new Set<string>();
  for (const [netId, pins] of graph.netToPins.entries()) {
    for (const pk of pins) {
      const { partId, pinId } = parsePinKey(pk);
      const part = graph.partsById.get(partId);
      if (!part) continue;
      const pinDef = getPartDef(part.type).pins.find((p) => p.id === pinId);
      if (!pinDef) continue;
      if (pinDef.role === "ground" || pinDef.capabilities.includes("power-out")) {
        railNets.add(netId);
      }
    }
  }

  // Build adjacency across resistors (and potentiometer wiper branches)
  const adj = new Map<string, Set<string>>();
  const addEdge = (a: string, b: string) => {
    if (a === b) return;
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a)!.add(b);
    adj.get(b)!.add(a);
  };

  for (const part of project.parts) {
    if (part.type === "resistor") {
      const na = graph.pinToNet.get(pinKey(part.id, "A"));
      const nb = graph.pinToNet.get(pinKey(part.id, "B"));
      if (na && nb) addEdge(na, nb);
    }
  }

  const visited = new Set<string>([startNet]);
  const queue: string[] = [startNet];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    const neighbors = adj.get(curr);
    if (!neighbors) continue;
    for (const next of neighbors) {
      if (next === targetNet) return true;
      if (visited.has(next)) continue;
      if (railNets.has(next)) continue;
      visited.add(next);
      queue.push(next);
    }
  }

  return false;
}
