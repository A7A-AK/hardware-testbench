import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { getPinDef, parsePinKey, pinKey } from "../catalog/parts";
import type {
  CircuitProject,
  ElectricalDiagnostic,
  ElectricalReport,
  PartInstance,
  SimulationSnapshot,
} from "../types/circuit";
import {
  buildPartMesh,
  getPinWorldPos,
  snapToGrid,
  updatePartVisual,
  type PartMeshHandle,
} from "./meshes";

export type InteractionMode = "select" | "wire";

export interface HoverPinInfo {
  partId: string;
  partLabel: string;
  pinId: string;
  pinLabel: string;
  role: string;
  maxVoltage?: number;
  liveVoltage: number | null;
  screenX: number;
  screenY: number;
}

export interface ViewportCallbacks {
  onSelectPart: (partId: string | null) => void;
  onSelectWire: (wireId: string | null) => void;
  onMovePart: (partId: string, x: number, z: number) => void;
  onCreateWire: (fromKey: string, toKey: string, color: string) => void;
  onHoverPin: (info: HoverPinInfo | null) => void;
  onButtonChange: (partId: string, pressed: boolean) => void;
  onPotChange: (partId: string, position: number) => void;
}

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && typeof mesh.geometry.dispose === "function") {
      mesh.geometry.dispose();
    }
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      for (const m of mat) {
        disposeMaterial(m);
      }
    } else if (mat) {
      disposeMaterial(mat);
    }
  });
}

function disposeMaterial(mat: THREE.Material): void {
  const std = mat as THREE.MeshStandardMaterial;
  if (std.map && typeof std.map.dispose === "function") {
    std.map.dispose();
  }
  mat.dispose();
}

function getPartVisualSignature(part: PartInstance): string {
  if (part.type === "resistor") return `resistor:${part.params.ohms ?? 220}`;
  if (part.type === "led") return `led:${part.params.color ?? "red"}`;
  return part.type;
}

export class WorkbenchViewport {
  private container: HTMLElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(42, 1, 0.1, 200);
  private controls: OrbitControls | null = null;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  private partHandles = new Map<string, PartMeshHandle>();
  private partVisualKeys = new Map<string, string>();
  private wireMeshes = new Map<string, THREE.Mesh>();
  private lastWireSignature = "";
  private lastFaultMarkerKey = "";
  private previewWireMesh: THREE.Mesh | null = null;
  private previewWireMat = new THREE.MeshBasicMaterial({ color: 0x3b82f6, transparent: true, opacity: 0.72 });
  private hoverHalo: THREE.Mesh;
  private faultPinMarkers = new THREE.Group();

  private project: CircuitProject | null = null;
  private electrical: ElectricalReport | null = null;
  private sim: SimulationSnapshot | null = null;
  private mode: InteractionMode = "select";
  private wireColor = "#3b82f6";
  private running = false;
  private selectedPartId: string | null = null;
  private selectedWireId: string | null = null;
  private wireStartPinKey: string | null = null;
  private focusedFault: ElectricalDiagnostic | null = null;

  private draggingPartId: string | null = null;
  private dragOffset = new THREE.Vector3();
  private activeButtonId: string | null = null;
  private draggingPot: { partId: string; startX: number; startPos: number } | null = null;

  private cameraLerpTarget: THREE.Vector3 | null = null;
  private rafId = 0;
  private clock = new THREE.Clock();
  private callbacks: ViewportCallbacks;

  constructor(callbacks: ViewportCallbacks) {
    this.callbacks = callbacks;
    this.scene.background = new THREE.Color(0x08090c);

    // Lighting
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x0b0d12, 0.85);
    this.scene.add(hemi);

    const dir = new THREE.DirectionalLight(0xffffff, 1.25);
    dir.position.set(12, 22, 14);
    dir.castShadow = true;
    dir.shadow.mapSize.set(2048, 2048);
    dir.shadow.camera.left = -22;
    dir.shadow.camera.right = 22;
    dir.shadow.camera.top = 22;
    dir.shadow.camera.bottom = -22;
    this.scene.add(dir);

    const rim = new THREE.DirectionalLight(0x828fff, 0.35);
    rim.position.set(-14, 10, -14);
    this.scene.add(rim);

    // Matte dark studio workbench table + millimeter grid
    const table = new THREE.Mesh(
      new THREE.PlaneGeometry(70, 70),
      new THREE.MeshStandardMaterial({ color: 0x0d0f14, roughness: 0.92, metalness: 0.05 })
    );
    table.rotation.x = -Math.PI / 2;
    table.receiveShadow = true;
    this.scene.add(table);

    const majorGrid = new THREE.GridHelper(50, 50, 0x262934, 0x171920);
    majorGrid.position.y = 0.005;
    this.scene.add(majorGrid);

    this.hoverHalo = new THREE.Mesh(
      new THREE.RingGeometry(0.1, 0.17, 20),
      new THREE.MeshBasicMaterial({ color: 0x828fff, side: THREE.DoubleSide })
    );
    this.hoverHalo.rotation.x = -Math.PI / 2;
    this.hoverHalo.visible = false;
    this.scene.add(this.hoverHalo);

    this.scene.add(this.faultPinMarkers);

    this.camera.position.set(0, 16.5, 17.5);
    this.camera.lookAt(0, 0, 0);
  }

  mount(container: HTMLElement): void {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setSize(container.clientWidth || 800, container.clientHeight || 600);
    container.innerHTML = "";
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.46;
    this.controls.minDistance = 4;
    this.controls.maxDistance = 45;
    this.controls.target.set(0, 0, 0);

    const dom = this.renderer.domElement;
    dom.addEventListener("pointermove", this.handlePointerMove);
    dom.addEventListener("pointerdown", this.handlePointerDown);
    window.addEventListener("pointerup", this.handlePointerUp);
    window.addEventListener("resize", this.resize);

    this.resize();
    this.animate();
  }

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener("pointerup", this.handlePointerUp);
    window.removeEventListener("resize", this.resize);
    this.cancelWire();
    this.previewWireMat.dispose();
    for (const h of this.partHandles.values()) {
      this.scene.remove(h.group);
      disposeObject3D(h.group);
    }
    this.partHandles.clear();
    this.partVisualKeys.clear();
    for (const m of this.wireMeshes.values()) {
      this.scene.remove(m);
      disposeObject3D(m);
    }
    this.wireMeshes.clear();
    for (const child of [...this.faultPinMarkers.children]) {
      this.faultPinMarkers.remove(child);
      disposeObject3D(child);
    }
    if (this.renderer) {
      const dom = this.renderer.domElement;
      dom.removeEventListener("pointermove", this.handlePointerMove);
      dom.removeEventListener("pointerdown", this.handlePointerDown);
      this.renderer.dispose();
    }
    this.controls?.dispose();
    this.container = null;
  }

  resize = (): void => {
    if (!this.container || !this.renderer) return;
    const w = this.container.clientWidth || 800;
    const h = this.container.clientHeight || 600;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  setMode(mode: InteractionMode): void {
    this.mode = mode;
    if (mode !== "wire") this.cancelWire();
  }

  setWireColor(hex: string): void {
    this.wireColor = hex;
  }

  setRunning(running: boolean): void {
    this.running = running;
    if (running) {
      this.cancelWire();
      this.draggingPartId = null;
    }
  }

  cancelWire(): void {
    this.wireStartPinKey = null;
    if (this.previewWireMesh) {
      this.scene.remove(this.previewWireMesh);
      this.previewWireMesh.geometry.dispose();
      this.previewWireMesh = null;
    }
  }

  setSelectedPart(partId: string | null): void {
    this.selectedPartId = partId;
    for (const [id, h] of this.partHandles.entries()) {
      h.selectionRing.visible = id === partId;
    }
  }

  setSelectedWire(wireId: string | null): void {
    this.selectedWireId = wireId;
    this.refreshWireHighlight();
  }

  setProject(project: CircuitProject, electrical: ElectricalReport): void {
    this.project = project;
    this.electrical = electrical;

    const nextIds = new Set(project.parts.map((p) => p.id));

    // Remove deleted parts and dispose their GPU resources
    for (const [id, handle] of this.partHandles.entries()) {
      if (!nextIds.has(id)) {
        this.scene.remove(handle.group);
        disposeObject3D(handle.group);
        this.partHandles.delete(id);
        this.partVisualKeys.delete(id);
      }
    }

    // Incrementally add, rebuild (only on geometry-affecting param change), or move/rotate parts
    const t = this.clock.getElapsedTime();
    for (const part of project.parts) {
      const visKey = getPartVisualSignature(part);
      const existing = this.partHandles.get(part.id);
      if (!existing || this.partVisualKeys.get(part.id) !== visKey) {
        if (existing) {
          this.scene.remove(existing.group);
          disposeObject3D(existing.group);
        }
        const handle = buildPartMesh(part);
        handle.selectionRing.visible = part.id === this.selectedPartId;
        this.scene.add(handle.group);
        this.partHandles.set(part.id, handle);
        this.partVisualKeys.set(part.id, visKey);
        updatePartVisual(handle, part, this.sim, electrical, t);
      } else {
        existing.group.position.set(part.x, 0, part.z);
        existing.group.rotation.y = (part.rotationY * Math.PI) / 180;
        existing.selectionRing.visible = part.id === this.selectedPartId;
        updatePartVisual(existing, part, this.sim, electrical, t);
      }
    }

    // Only rebuild wire meshes when wire definitions or part transforms changed
    const wireSig =
      project.parts.map((p) => `${p.id}@${p.x},${p.z},${p.rotationY}`).join("|") +
      "::" +
      project.wires.map((w) => `${w.id}:${w.from}>${w.to}:${w.color}`).join("|");
    if (wireSig !== this.lastWireSignature) {
      this.lastWireSignature = wireSig;
      this.rebuildWires();
    }

    this.applyFaultHighlights();
  }

  updateVisuals(sim: SimulationSnapshot | null, electrical: ElectricalReport): void {
    this.sim = sim;
    this.electrical = electrical;
    if (!this.project) return;
    const t = this.clock.getElapsedTime();
    for (const part of this.project.parts) {
      const h = this.partHandles.get(part.id);
      if (h) updatePartVisual(h, part, sim, electrical, t);
    }
    this.applyFaultHighlights();
  }

  focusFault(diag: ElectricalDiagnostic | null): void {
    this.focusedFault = diag;
    this.applyFaultHighlights();
    if (!diag || !this.project) return;

    const pts: THREE.Vector3[] = [];
    for (const pk of diag.pinKeys) {
      const { partId, pinId } = parsePinKey(pk);
      const p = this.project.parts.find((x) => x.id === partId);
      if (p) pts.push(getPinWorldPos(p, pinId));
    }
    if (pts.length === 0) {
      for (const pid of diag.partIds) {
        const p = this.project.parts.find((x) => x.id === pid);
        if (p) pts.push(new THREE.Vector3(p.x, 0.3, p.z));
      }
    }
    if (pts.length > 0) {
      const center = new THREE.Vector3();
      for (const pt of pts) center.add(pt);
      center.divideScalar(pts.length);
      this.cameraLerpTarget = center;
    }
  }

  private buildArchedWireGeometry(start: THREE.Vector3, end: THREE.Vector3): THREE.TubeGeometry {
    const dist = start.distanceTo(end);
    const archH = Math.min(3.4, Math.max(0.75, dist * 0.24));
    const p1 = new THREE.Vector3(start.x, start.y + archH * 0.72, start.z);
    const mid = new THREE.Vector3((start.x + end.x) / 2, Math.max(start.y, end.y) + archH, (start.z + end.z) / 2);
    const p2 = new THREE.Vector3(end.x, end.y + archH * 0.72, end.z);
    const curve = new THREE.CatmullRomCurve3([start, p1, mid, p2, end]);
    return new THREE.TubeGeometry(curve, 24, 0.055, 8, false);
  }

  private rebuildWires(): void {
    for (const m of this.wireMeshes.values()) {
      this.scene.remove(m);
      disposeObject3D(m);
    }
    this.wireMeshes.clear();
    if (!this.project) return;

    const partMap = new Map(this.project.parts.map((p) => [p.id, p]));
    for (const w of this.project.wires) {
      const a = parsePinKey(w.from);
      const b = parsePinKey(w.to);
      const pa = partMap.get(a.partId);
      const pb = partMap.get(b.partId);
      if (!pa || !pb) continue;
      const start = getPinWorldPos(pa, a.pinId);
      const end = getPinWorldPos(pb, b.pinId);
      const geo = this.buildArchedWireGeometry(start, end);
      const mat = new THREE.MeshStandardMaterial({
        color: w.color,
        roughness: 0.45,
        metalness: 0.08,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.userData = { kind: "wire", wireId: w.id, baseColor: w.color };
      this.scene.add(mesh);
      this.wireMeshes.set(w.id, mesh);
    }
    this.refreshWireHighlight();
  }

  private refreshWireHighlight(): void {
    const faultWireSet = new Set(this.focusedFault?.wireIds ?? []);
    const faultColor = this.focusedFault?.severity === "warning" ? 0xf5a623 : 0xe5484d;
    for (const [id, mesh] of this.wireMeshes.entries()) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      if (faultWireSet.has(id)) {
        mat.emissive.setHex(faultColor);
        mat.emissiveIntensity = 1.1;
      } else if (id === this.selectedWireId) {
        mat.emissive.setHex(0x828fff);
        mat.emissiveIntensity = 0.9;
      } else {
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0;
      }
    }
  }

  private applyFaultHighlights(): void {
    const diagPartSeverity = new Map<string, "error" | "warning">();
    for (const d of this.electrical?.diagnostics ?? []) {
      for (const pid of d.partIds) {
        if (diagPartSeverity.get(pid) !== "error") {
          diagPartSeverity.set(pid, d.severity);
        }
      }
    }
    if (this.focusedFault) {
      for (const pid of this.focusedFault.partIds) {
        diagPartSeverity.set(pid, this.focusedFault.severity);
      }
    }

    for (const [partId, handle] of this.partHandles.entries()) {
      const sev = diagPartSeverity.get(partId);
      handle.faultRing.visible = Boolean(sev);
      if (sev) {
        const mat = handle.faultRing.material as THREE.MeshBasicMaterial;
        mat.color.setHex(sev === "error" ? 0xe5484d : 0xf5a623);
      }
    }

    // Pin markers for currently focused fault (rebuilt only when fault or part transforms change)
    const faultMarkerKey = this.focusedFault
      ? `${this.focusedFault.id}:${this.focusedFault.severity}:${this.focusedFault.pinKeys.join(",")}:${this.lastWireSignature}`
      : "";
    if (faultMarkerKey !== this.lastFaultMarkerKey) {
      this.lastFaultMarkerKey = faultMarkerKey;
      for (const child of [...this.faultPinMarkers.children]) {
        this.faultPinMarkers.remove(child);
        disposeObject3D(child);
      }
      if (this.focusedFault && this.project) {
        const color = this.focusedFault.severity === "error" ? 0xe5484d : 0xf5a623;
        for (const pk of this.focusedFault.pinKeys) {
          const { partId, pinId } = parsePinKey(pk);
          const p = this.project.parts.find((x) => x.id === partId);
          if (!p) continue;
          const pos = getPinWorldPos(p, pinId);
          const ring = new THREE.Mesh(
            new THREE.RingGeometry(0.14, 0.24, 20),
            new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide })
          );
          ring.rotation.x = -Math.PI / 2;
          ring.position.set(pos.x, pos.y + 0.08, pos.z);
          this.faultPinMarkers.add(ring);
        }
      }
    }

    this.refreshWireHighlight();
  }

  private updatePointer(ev: PointerEvent): void {
    if (!this.renderer) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private pickPin(): { partId: string; pinId: string; worldPos: THREE.Vector3 } | null {
    if (!this.project) return null;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets: THREE.Object3D[] = [];
    for (const h of this.partHandles.values()) {
      for (const pm of h.pinMeshes.values()) targets.push(pm);
      if (h.breadboardInstanced) targets.push(h.breadboardInstanced);
    }
    const hits = this.raycaster.intersectObjects(targets, true);
    for (const hit of hits) {
      const ud = hit.object.userData;
      if (ud?.kind === "pin") {
        const p = this.project.parts.find((x) => x.id === ud.partId);
        if (p) return { partId: ud.partId, pinId: ud.pinId, worldPos: getPinWorldPos(p, ud.pinId) };
      }
      if (ud?.kind === "breadboard-pins" && hit.instanceId !== undefined) {
        const pinId = (ud.pinIds as string[])[hit.instanceId];
        const p = this.project.parts.find((x) => x.id === ud.partId);
        if (p && pinId) return { partId: ud.partId, pinId, worldPos: getPinWorldPos(p, pinId) };
      }
    }
    return null;
  }

  private pickWire(): string | null {
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(Array.from(this.wireMeshes.values()), false);
    if (hits.length > 0) {
      return (hits[0]!.object.userData?.wireId as string) ?? null;
    }
    return null;
  }

  private pickPart(): PartInstance | null {
    if (!this.project) return null;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const groups = Array.from(this.partHandles.values()).map((h) => h.group);
    const hits = this.raycaster.intersectObjects(groups, true);
    for (const hit of hits) {
      let cur: THREE.Object3D | null = hit.object;
      while (cur) {
        if (cur.userData?.kind === "part") {
          return this.project.parts.find((p) => p.id === cur!.userData.partId) ?? null;
        }
        cur = cur.parent;
      }
    }
    return null;
  }

  private getGroundPoint(): THREE.Vector3 | null {
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const pt = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(this.groundPlane, pt) ? pt : null;
  }

  private handlePointerMove = (ev: PointerEvent): void => {
    this.updatePointer(ev);

    // Interactive potentiometer drag during simulation
    if (this.draggingPot) {
      const dx = (ev.clientX - this.draggingPot.startX) / 140;
      const nextPos = Math.max(0, Math.min(1, this.draggingPot.startPos + dx));
      this.callbacks.onPotChange(this.draggingPot.partId, nextPos);
      return;
    }

    // Part dragging in edit mode
    if (this.draggingPartId && !this.running) {
      const pt = this.getGroundPoint();
      if (pt) {
        const nx = snapToGrid(pt.x + this.dragOffset.x);
        const nz = snapToGrid(pt.z + this.dragOffset.z);
        const handle = this.partHandles.get(this.draggingPartId);
        if (handle) {
          handle.group.position.set(nx, 0, nz);
        }
        this.callbacks.onMovePart(this.draggingPartId, nx, nz);
      }
      return;
    }

    // Hover pin detection
    const pinHit = this.pickPin();
    if (pinHit && this.project) {
      const part = this.project.parts.find((p) => p.id === pinHit.partId);
      const pinDef = part ? getPinDef(part.type, pinHit.pinId) : undefined;
      if (part && pinDef) {
        this.hoverHalo.position.set(pinHit.worldPos.x, pinHit.worldPos.y + 0.09, pinHit.worldPos.z);
        this.hoverHalo.visible = true;
        const pk = pinKey(part.id, pinDef.id);
        this.callbacks.onHoverPin({
          partId: part.id,
          partLabel: part.label,
          pinId: pinDef.id,
          pinLabel: pinDef.label,
          role: pinDef.role,
          maxVoltage: pinDef.maxVoltage,
          liveVoltage: this.electrical?.pinVoltages[pk] ?? null,
          screenX: ev.clientX,
          screenY: ev.clientY,
        });
      }
    } else {
      this.hoverHalo.visible = false;
      this.callbacks.onHoverPin(null);
    }

    // Update live rubber-band wire preview
    if (this.mode === "wire" && this.wireStartPinKey && this.project) {
      const { partId, pinId } = parsePinKey(this.wireStartPinKey);
      const startPart = this.project.parts.find((p) => p.id === partId);
      if (startPart) {
        const startPos = getPinWorldPos(startPart, pinId);
        const endPos = pinHit?.worldPos ?? this.getGroundPoint();
        if (endPos) {
          const geo = this.buildArchedWireGeometry(startPos, endPos);
          this.previewWireMat.color.set(this.wireColor);
          if (this.previewWireMesh) {
            this.previewWireMesh.geometry.dispose();
            this.previewWireMesh.geometry = geo;
          } else {
            this.previewWireMesh = new THREE.Mesh(geo, this.previewWireMat);
            this.scene.add(this.previewWireMesh);
          }
        }
      }
    }
  };

  private handlePointerDown = (ev: PointerEvent): void => {
    if (ev.button !== 0) return;
    this.updatePointer(ev);
    this.cameraLerpTarget = null;

    // Simulation running -> edit-locked; clicks actuate push buttons & potentiometers
    if (this.running) {
      const part = this.pickPart();
      if (part?.type === "push-button") {
        this.activeButtonId = part.id;
        if (this.controls) this.controls.enabled = false;
        this.callbacks.onButtonChange(part.id, true);
        return;
      }
      if (part?.type === "potentiometer") {
        const curPos = this.sim?.potPositions[part.id] ?? Number(part.params.position ?? 0.5);
        this.draggingPot = { partId: part.id, startX: ev.clientX, startPos: curPos };
        if (this.controls) this.controls.enabled = false;
        return;
      }
      return;
    }

    // Wire mode: click pin A then pin B
    if (this.mode === "wire") {
      const pinHit = this.pickPin();
      if (pinHit) {
        const pk = pinKey(pinHit.partId, pinHit.pinId);
        if (!this.wireStartPinKey) {
          this.wireStartPinKey = pk;
        } else if (this.wireStartPinKey !== pk) {
          this.callbacks.onCreateWire(this.wireStartPinKey, pk, this.wireColor);
          this.cancelWire();
        }
        return;
      }
      const wireId = this.pickWire();
      if (wireId) {
        this.callbacks.onSelectPart(null);
        this.callbacks.onSelectWire(wireId);
      }
      return;
    }

    // Select / Move mode
    const wireId = this.pickWire();
    if (wireId) {
      this.callbacks.onSelectPart(null);
      this.callbacks.onSelectWire(wireId);
      return;
    }

    const part = this.pickPart();
    if (part) {
      this.callbacks.onSelectWire(null);
      this.callbacks.onSelectPart(part.id);
      const pt = this.getGroundPoint();
      if (pt) {
        this.draggingPartId = part.id;
        this.dragOffset.set(part.x - pt.x, 0, part.z - pt.z);
        if (this.controls) this.controls.enabled = false;
      }
    } else {
      this.callbacks.onSelectPart(null);
      this.callbacks.onSelectWire(null);
    }
  };

  private handlePointerUp = (): void => {
    if (this.activeButtonId) {
      this.callbacks.onButtonChange(this.activeButtonId, false);
      this.activeButtonId = null;
    }
    if (this.draggingPot) {
      this.draggingPot = null;
    }
    if (this.draggingPartId) {
      this.draggingPartId = null;
    }
    if (this.controls) this.controls.enabled = true;
  };

  private animate = (): void => {
    this.rafId = requestAnimationFrame(this.animate);
    const t = this.clock.getElapsedTime();

    if (this.cameraLerpTarget && this.controls) {
      this.controls.target.lerp(this.cameraLerpTarget, 0.12);
      if (this.controls.target.distanceTo(this.cameraLerpTarget) < 0.05) {
        this.cameraLerpTarget = null;
      }
    }

    // Subtle pulsing on fault rings & buzzer/antenna animations
    const pulseOpacity = 0.55 + 0.4 * Math.sin(t * 5);
    for (const h of this.partHandles.values()) {
      if (h.faultRing.visible) {
        (h.faultRing.material as THREE.MeshBasicMaterial).opacity = pulseOpacity;
      }
    }

    if (this.project && this.electrical && this.running) {
      for (const p of this.project.parts) {
        if (p.type === "buzzer" || p.type === "esp32-devkit") {
          const h = this.partHandles.get(p.id);
          if (h) updatePartVisual(h, p, this.sim, this.electrical, t);
        }
      }
    }

    this.controls?.update();
    if (this.renderer) {
      this.renderer.render(this.scene, this.camera);
    }
  };
}
