import type { CircuitProject, PartInstance, PartType, WireConnection } from "../types/circuit";
import { getPinDef, PART_CATALOG, parsePinKey } from "./parts";

export type ParseProjectResult =
  | { ok: true; project: CircuitProject }
  | { ok: false; error: string };

export function serializeProject(project: CircuitProject): string {
  return JSON.stringify(project, null, 2);
}

export function parseProject(raw: string): ParseProjectResult {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    return { ok: false, error: `Invalid JSON: ${err instanceof Error ? err.message : "parse error"}` };
  }

  if (!data || typeof data !== "object") {
    return { ok: false, error: "Project file must contain a JSON object." };
  }

  const obj = data as Record<string, unknown>;
  if (obj.version !== 1) {
    return { ok: false, error: `Unsupported project version: ${String(obj.version)}. Expected 1.` };
  }
  if (typeof obj.name !== "string" || obj.name.trim().length === 0) {
    return { ok: false, error: "Project must include a non-empty string name." };
  }
  if (!Array.isArray(obj.parts)) {
    return { ok: false, error: "Project 'parts' field must be an array." };
  }
  if (!Array.isArray(obj.wires)) {
    return { ok: false, error: "Project 'wires' field must be an array." };
  }

  const partIds = new Set<string>();
  const partsById = new Map<string, PartInstance>();
  const parts: PartInstance[] = [];

  for (let i = 0; i < obj.parts.length; i++) {
    const p = obj.parts[i] as Record<string, unknown> | null;
    if (!p || typeof p !== "object") {
      return { ok: false, error: `Part at index ${i} is not an object.` };
    }
    if (typeof p.id !== "string" || p.id.trim().length === 0 || p.id.includes(":")) {
      return { ok: false, error: `Part at index ${i} is missing a valid id (cannot be empty or contain ':').` };
    }
    if (partIds.has(p.id)) {
      return { ok: false, error: `Duplicate part id '${p.id}'.` };
    }
    if (typeof p.type !== "string" || !Object.prototype.hasOwnProperty.call(PART_CATALOG, p.type)) {
      return { ok: false, error: `Part '${p.id}' has unknown type '${String(p.type)}'.` };
    }
    if (typeof p.x !== "number" || !Number.isFinite(p.x) || typeof p.z !== "number" || !Number.isFinite(p.z)) {
      return { ok: false, error: `Part '${p.id}' has invalid x/z coordinates.` };
    }
    const rotationY = typeof p.rotationY === "number" && Number.isFinite(p.rotationY) ? p.rotationY : 0;
    const label = typeof p.label === "string" && p.label.trim().length > 0 ? p.label : PART_CATALOG[p.type as PartType].shortName;
    const rawParams = p.params && typeof p.params === "object" && !Array.isArray(p.params) ? (p.params as Record<string, unknown>) : {};
    const params: Record<string, string | number | boolean> = { ...PART_CATALOG[p.type as PartType].defaultParams };
    for (const [k, v] of Object.entries(rawParams)) {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        params[k] = v;
      }
    }
    const sketch = typeof p.sketch === "string" ? p.sketch : "";
    const instance: PartInstance = {
      id: p.id,
      type: p.type as PartType,
      label,
      x: p.x,
      z: p.z,
      rotationY,
      params,
      sketch,
    };
    partIds.add(p.id);
    partsById.set(p.id, instance);
    parts.push(instance);
  }

  const wireIds = new Set<string>();
  const wires: WireConnection[] = [];
  for (let i = 0; i < obj.wires.length; i++) {
    const w = obj.wires[i] as Record<string, unknown> | null;
    if (!w || typeof w !== "object") {
      return { ok: false, error: `Wire at index ${i} is not an object.` };
    }
    if (typeof w.id !== "string" || w.id.trim().length === 0) {
      return { ok: false, error: `Wire at index ${i} is missing a valid id.` };
    }
    if (wireIds.has(w.id)) {
      return { ok: false, error: `Duplicate wire id '${w.id}'.` };
    }
    if (typeof w.from !== "string" || typeof w.to !== "string") {
      return { ok: false, error: `Wire '${w.id}' must have string 'from' and 'to' endpoints.` };
    }
    if (w.from === w.to) {
      return { ok: false, error: `Wire '${w.id}' connects a pin to itself ('${w.from}').` };
    }
    for (const endpoint of [w.from, w.to]) {
      const { partId, pinId } = parsePinKey(endpoint);
      const part = partsById.get(partId);
      if (!part) {
        return { ok: false, error: `Wire '${w.id}' references missing part '${partId}' in '${endpoint}'.` };
      }
      if (!getPinDef(part.type, pinId)) {
        return { ok: false, error: `Wire '${w.id}' references unknown pin '${pinId}' on part '${partId}' (${part.type}).` };
      }
    }
    wireIds.add(w.id);
    wires.push({
      id: w.id,
      from: w.from,
      to: w.to,
      color: typeof w.color === "string" && w.color.length > 0 ? w.color : "#3b82f6",
    });
  }

  return {
    ok: true,
    project: {
      version: 1,
      name: obj.name,
      parts,
      wires,
    },
  };
}
