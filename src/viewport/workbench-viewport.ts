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
  localZToSonarDistance,
  snapToGrid,
  updatePartVisual,
  type PartMeshHandle,
} from "./meshes";
import {
  computeCatenaryPoints,
  shortestAngleDeltaDeg,
  stepSpring,
  type SpringState,
} from "./physics";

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
  onResetBoard: (partId: string) => void;
  onToggleSupply: (partId: string) => void;
  onSonarDistanceChange: (partId: string, distanceCm: number) => void;
}

interface WireVisual {
  group: THREE.Group;
  tube: THREE.Mesh;
  swayX: SpringState;
  swayZ: SpringState;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
}

interface FaultParticle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  kind: "smoke" | "spark";
}

function disposeMaterial(mat: THREE.Material): void {
  const std = mat as THREE.MeshStandardMaterial;
  if (std.map && typeof std.map.dispose === "function") {
    std.map.dispose();
  }
  mat.dispose();
}

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && typeof mesh.geometry.dispose === "function") {
      mesh.geometry.dispose();
    }
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      for (const m of mat) disposeMaterial(m);
    } else if (mat) {
      disposeMaterial(mat);
    }
  });
}

function getPartVisualSignature(part: PartInstance): string {
  if (part.type === "resistor") return `resistor:${part.params.ohms ?? 220}`;
  if (part.type === "led") return `led:${part.params.color ?? "red"}`;
  return part.type;
}

const DUPONT_GEO = new THREE.BoxGeometry(0.14, 0.34, 0.14);
const PARTICLE_GEO = new THREE.SphereGeometry(0.11, 8, 8);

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
  private wireVisuals = new Map<string, WireVisual>();
  private lastWireSignature = "";
  private lastFaultMarkerKey = "";
  private previewWireMesh: THREE.Mesh | null = null;
  private previewWireMat = new THREE.MeshBasicMaterial({ color: 0x3b82f6, transparent: true, opacity: 0.75 });
  private hoverHalo: THREE.Mesh;
  private faultPinMarkers = new THREE.Group();
  private particleGroup = new THREE.Group();
  private particles: FaultParticle[] = [];
  private particleSpawnAccum = 0;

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
  private lastDragPos = new THREE.Vector2();
  private activeButtonId: string | null = null;
  private draggingPot: { partId: string; startX: number; startPos: number } | null = null;
  private draggingSonarId: string | null = null;

  private cameraLerpTarget: THREE.Vector3 | null = null;
  private cameraLerpPos: THREE.Vector3 | null = null;
  private rafId = 0;
  private clock = new THREE.Clock();
  private callbacks: ViewportCallbacks;

  constructor(callbacks: ViewportCallbacks) {
    this.callbacks = callbacks;
    this.scene.background = new THREE.Color(0x08090c);
    this.scene.fog = new THREE.FogExp2(0x08090c, 0.012);

    // 3-point studio bench lighting
    const hemi = new THREE.HemisphereLight(0xe0ecff, 0x0b0d14, 0.9);
    this.scene.add(hemi);

    const dir = new THREE.DirectionalLight(0xffffff, 1.3);
    dir.position.set(12, 22, 14);
    dir.castShadow = true;
    dir.shadow.mapSize.set(2048, 2048);
    dir.shadow.bias = -0.0004;
    dir.shadow.camera.left = -24;
    dir.shadow.camera.right = 24;
    dir.shadow.camera.top = 24;
    dir.shadow.camera.bottom = -24;
    this.scene.add(dir);

    const rim = new THREE.DirectionalLight(0x828fff, 0.42);
    rim.position.set(-14, 11, -14);
    this.scene.add(rim);

    // Matte dark studio workbench table + dual grid
    const table = new THREE.Mesh(
      new THREE.PlaneGeometry(80, 80),
      new THREE.MeshStandardMaterial({ color: 0x0c0e13, roughness: 0.9, metalness: 0.06 })
    );
    table.rotation.x = -Math.PI / 2;
    table.receiveShadow = true;
    this.scene.add(table);

    const majorGrid = new THREE.GridHelper(56, 56, 0x262a36, 0x161922);
    majorGrid.position.y = 0.005;
    this.scene.add(majorGrid);

    this.hoverHalo = new THREE.Mesh(
      new THREE.RingGeometry(0.1, 0.18, 22),
      new THREE.MeshBasicMaterial({ color: 0x828fff, side: THREE.DoubleSide })
    );
    this.hoverHalo.rotation.x = -Math.PI / 2;
    this.hoverHalo.visible = false;
    this.scene.add(this.hoverHalo);

    this.scene.add(this.faultPinMarkers);
    this.scene.add(this.particleGroup);

    this.camera.position.set(0, 15.5, 16.5);
    this.camera.lookAt(0, 0, 0);
  }

  mount(container: HTMLElement): void {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setSize(container.clientWidth || 800, container.clientHeight || 600);
    container.innerHTML = "";
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.maxPolarAngle = Math.PI * 0.46;
    this.controls.minDistance = 4;
    this.controls.maxDistance = 46;
    this.controls.target.set(0, 0, 0);

    const dom = this.renderer.domElement;
    dom.addEventListener("pointermove", this.handlePointerMove);
    dom.addEventListener("pointerdown", this.handlePointerDown);
    window.addEventListener("pointerup", this.handlePointerUp);
    window.addEventListener("resize", this.resize);

    this.resize();
    this.clock.start();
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
    for (const wv of this.wireVisuals.values()) {
      this.scene.remove(wv.group);
      disposeObject3D(wv.group);
    }
    this.wireVisuals.clear();
    for (const p of this.particles) {
      this.particleGroup.remove(p.mesh);
      disposeMaterial(p.mesh.material as THREE.Material);
    }
    this.particles = [];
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

  fitCircuit(): void {
    if (!this.project || this.project.parts.length === 0) {
      this.cameraLerpTarget = new THREE.Vector3(0, 0, 0);
      this.cameraLerpPos = new THREE.Vector3(0, 15.5, 16.5);
      return;
    }
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of this.project.parts) {
      minX = Math.min(minX, p.x - 3);
      maxX = Math.max(maxX, p.x + 3);
      minZ = Math.min(minZ, p.z - 3);
      maxZ = Math.max(maxZ, p.z + 3);
    }
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const span = Math.max(10, maxX - minX, maxZ - minZ);
    this.cameraLerpTarget = new THREE.Vector3(cx, 0, cz);
    this.cameraLerpPos = new THREE.Vector3(cx, span * 0.85, cz + span * 0.92);
  }

  setProject(project: CircuitProject, electrical: ElectricalReport): void {
    const isInitialLoad = this.project === null || this.project.name !== project.name;
    this.project = project;
    this.electrical = electrical;

    const nextIds = new Set(project.parts.map((p) => p.id));

    for (const [id, handle] of this.partHandles.entries()) {
      if (!nextIds.has(id)) {
        this.scene.remove(handle.group);
        disposeObject3D(handle.group);
        this.partHandles.delete(id);
        this.partVisualKeys.delete(id);
      }
    }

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
        // Subtle drop-in settle physics when spawning a brand-new part onto the bench
        if (!isInitialLoad && !existing) {
          handle.dropSpring = { value: 1.4, velocity: 0 };
          handle.group.position.y = 1.4;
        }
        this.scene.add(handle.group);
        this.partHandles.set(part.id, handle);
        this.partVisualKeys.set(part.id, visKey);
        updatePartVisual(handle, part, this.sim, electrical, t, 1 / 60);
      } else {
        existing.group.position.x = part.x;
        existing.group.position.z = part.z;
        existing.selectionRing.visible = part.id === this.selectedPartId;
        updatePartVisual(existing, part, this.sim, electrical, t, 1 / 60);
      }
    }

    const wireSig =
      project.parts.map((p) => `${p.id}@${p.x.toFixed(3)},${p.z.toFixed(3)},${p.rotationY}`).join("|") +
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
      if (h) updatePartVisual(h, part, sim, electrical, t, 1 / 60);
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
      this.cameraLerpPos = new THREE.Vector3(center.x, 10.5, center.z + 10.5);
    }
  }

  private buildCatenaryTubeGeometry(
    start: THREE.Vector3,
    end: THREE.Vector3,
    swayX = 0,
    swayZ = 0
  ): THREE.TubeGeometry {
    const dist = start.distanceTo(end);
    const archH = Math.min(3.5, Math.max(0.8, dist * 0.24));
    const rawPts = computeCatenaryPoints(
      { x: start.x, y: start.y + 0.24, z: start.z },
      { x: end.x, y: end.y + 0.24, z: end.z },
      archH,
      { x: swayX, y: 0, z: swayZ },
      24
    );
    const vecs = rawPts.map((p) => new THREE.Vector3(p.x, p.y, p.z));
    const curve = new THREE.CatmullRomCurve3(vecs);
    return new THREE.TubeGeometry(curve, 26, 0.052, 8, false);
  }

  private rebuildWires(): void {
    const prevSways = new Map<string, { swayX: SpringState; swayZ: SpringState }>();
    for (const [id, wv] of this.wireVisuals.entries()) {
      prevSways.set(id, { swayX: wv.swayX, swayZ: wv.swayZ });
      this.scene.remove(wv.group);
      disposeObject3D(wv.group);
    }
    this.wireVisuals.clear();
    if (!this.project) return;

    const partMap = new Map(this.project.parts.map((p) => [p.id, p]));
    const dupontMat = new THREE.MeshStandardMaterial({ color: 0x15171d, roughness: 0.65 });

    for (const w of this.project.wires) {
      const a = parsePinKey(w.from);
      const b = parsePinKey(w.to);
      const pa = partMap.get(a.partId);
      const pb = partMap.get(b.partId);
      if (!pa || !pb) continue;

      const start = getPinWorldPos(pa, a.pinId);
      const end = getPinWorldPos(pb, b.pinId);
      const saved = prevSways.get(w.id);
      const swayX = saved?.swayX ?? { value: 0, velocity: 0 };
      const swayZ = saved?.swayZ ?? { value: 0, velocity: 0 };

      const wGroup = new THREE.Group();
      const geo = this.buildCatenaryTubeGeometry(start, end, swayX.value, swayZ.value);
      const mat = new THREE.MeshStandardMaterial({
        color: w.color,
        roughness: 0.42,
        metalness: 0.1,
      });
      const tube = new THREE.Mesh(geo, mat);
      tube.castShadow = true;
      tube.userData = { kind: "wire", wireId: w.id, baseColor: w.color };
      wGroup.add(tube);

      // Black DuPont connector boots plugged vertically onto both pins
      const bootA = new THREE.Mesh(DUPONT_GEO, dupontMat.clone());
      bootA.position.set(start.x, start.y + 0.15, start.z);
      bootA.userData = { kind: "wire", wireId: w.id };
      const bootB = new THREE.Mesh(DUPONT_GEO, dupontMat.clone());
      bootB.position.set(end.x, end.y + 0.15, end.z);
      bootB.userData = { kind: "wire", wireId: w.id };
      wGroup.add(bootA, bootB);

      this.scene.add(wGroup);
      this.wireVisuals.set(w.id, { group: wGroup, tube, swayX, swayZ, startPos: start, endPos: end });
    }
    dupontMat.dispose();
    this.refreshWireHighlight();
  }

  private exciteConnectedWires(partId: string, impulseX: number, impulseZ: number): void {
    if (!this.project) return;
    for (const w of this.project.wires) {
      if (w.from.startsWith(`${partId}:`) || w.to.startsWith(`${partId}:`)) {
        const wv = this.wireVisuals.get(w.id);
        if (wv) {
          wv.swayX.velocity = Math.max(-5, Math.min(5, wv.swayX.velocity - impulseX * 12));
          wv.swayZ.velocity = Math.max(-5, Math.min(5, wv.swayZ.velocity - impulseZ * 12));
        }
      }
    }
  }

  private refreshWireHighlight(): void {
    const faultWireSet = new Set(this.focusedFault?.wireIds ?? []);
    const faultColor = this.focusedFault?.severity === "warning" ? 0xf5a623 : 0xe5484d;
    for (const [id, wv] of this.wireVisuals.entries()) {
      const mat = wv.tube.material as THREE.MeshStandardMaterial;
      if (faultWireSet.has(id)) {
        mat.emissive.setHex(faultColor);
        mat.emissiveIntensity = 1.15;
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
            new THREE.RingGeometry(0.14, 0.25, 20),
            new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide })
          );
          ring.rotation.x = -Math.PI / 2;
          ring.position.set(pos.x, pos.y + 0.09, pos.z);
          this.faultPinMarkers.add(ring);
        }
      }
    }

    this.refreshWireHighlight();
  }

  private spawnFaultParticle(pos: THREE.Vector3, kind: "smoke" | "spark"): void {
    if (this.particles.length >= 44) return;
    const mat = new THREE.MeshBasicMaterial({
      color: kind === "smoke" ? 0x3b3f4a : 0xf97316,
      transparent: true,
      opacity: kind === "smoke" ? 0.52 : 0.95,
    });
    const mesh = new THREE.Mesh(PARTICLE_GEO, mat);
    mesh.position.copy(pos);
    const scale = kind === "smoke" ? 0.9 : 0.42;
    mesh.scale.set(scale, scale, scale);
    this.particleGroup.add(mesh);

    const vel =
      kind === "smoke"
        ? new THREE.Vector3((Math.random() - 0.5) * 0.35, 0.9 + Math.random() * 0.5, (Math.random() - 0.5) * 0.35)
        : new THREE.Vector3((Math.random() - 0.5) * 2.4, 1.5 + Math.random() * 1.4, (Math.random() - 0.5) * 2.4);

    this.particles.push({
      mesh,
      vel,
      age: 0,
      maxAge: kind === "smoke" ? 1.4 : 0.45,
      kind,
    });
  }

  private stepParticles(dt: number): void {
    // Emit smoke/sparks from burned-out LEDs and active short circuits
    if (this.project && this.electrical) {
      this.particleSpawnAccum += dt;
      if (this.particleSpawnAccum >= 0.14) {
        this.particleSpawnAccum = 0;
        for (const p of this.project.parts) {
          const st = this.electrical.componentStates[p.id];
          if (p.type === "led" && st?.burnedOut) {
            this.spawnFaultParticle(new THREE.Vector3(p.x, 0.88, p.z), "smoke");
            if (Math.random() < 0.35) {
              this.spawnFaultParticle(new THREE.Vector3(p.x, 0.78, p.z), "spark");
            }
          }
        }
        for (const d of this.electrical.diagnostics) {
          if (d.code === "SHORT_CIRCUIT" && d.partIds[0]) {
            const p = this.project.parts.find((x) => x.id === d.partIds[0]);
            if (p && Math.random() < 0.5) {
              this.spawnFaultParticle(new THREE.Vector3(p.x, 1.0, p.z), "spark");
            }
          }
        }
      }
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const pt = this.particles[i]!;
      pt.age += dt;
      if (pt.age >= pt.maxAge) {
        this.particleGroup.remove(pt.mesh);
        disposeMaterial(pt.mesh.material as THREE.Material);
        this.particles.splice(i, 1);
        continue;
      }
      const frac = pt.age / pt.maxAge;
      if (pt.kind === "spark") {
        pt.vel.y -= 6.5 * dt; // Gravity on sparks
      }
      pt.mesh.position.addScaledVector(pt.vel, dt);
      const mat = pt.mesh.material as THREE.MeshBasicMaterial;
      if (pt.kind === "smoke") {
        const s = 0.9 + frac * 1.9;
        pt.mesh.scale.set(s, s, s);
        mat.opacity = (1 - frac) * 0.45;
      } else {
        mat.opacity = 1 - frac;
      }
    }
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

  private pickInteractive(): { action: string; partId: string } | null {
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const groups = Array.from(this.partHandles.values()).map((h) => h.group);
    const hits = this.raycaster.intersectObjects(groups, true);
    for (const hit of hits) {
      const ud = hit.object.userData;
      if (ud?.kind === "part-interactive" && ud.action && ud.partId) {
        return { action: ud.action as string, partId: ud.partId as string };
      }
    }
    return null;
  }

  private pickWire(): string | null {
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets = Array.from(this.wireVisuals.values()).map((wv) => wv.tube);
    const hits = this.raycaster.intersectObjects(targets, false);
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

    if (this.draggingPot) {
      const dx = (ev.clientX - this.draggingPot.startX) / 140;
      const nextPos = Math.max(0, Math.min(1, this.draggingPot.startPos + dx));
      this.callbacks.onPotChange(this.draggingPot.partId, nextPos);
      return;
    }

    // Dragging HC-SR04 3D obstacle target paddle along sensor's local -Z axis
    if (this.draggingSonarId && this.project) {
      const part = this.project.parts.find((p) => p.id === this.draggingSonarId);
      const handle = this.partHandles.get(this.draggingSonarId);
      const pt = this.getGroundPoint();
      if (part && handle && pt) {
        const local = handle.group.worldToLocal(pt.clone());
        const distCm = localZToSonarDistance(local.z);
        this.callbacks.onSonarDistanceChange(this.draggingSonarId, distCm);
      }
      return;
    }

    if (this.draggingPartId && !this.running) {
      const pt = this.getGroundPoint();
      if (pt) {
        const nx = snapToGrid(pt.x + this.dragOffset.x);
        const nz = snapToGrid(pt.z + this.dragOffset.z);
        const dx = nx - this.lastDragPos.x;
        const dz = nz - this.lastDragPos.y;
        if (Math.abs(dx) > 0.001 || Math.abs(dz) > 0.001) {
          this.exciteConnectedWires(this.draggingPartId, dx, dz);
          this.lastDragPos.set(nx, nz);
        }
        const handle = this.partHandles.get(this.draggingPartId);
        if (handle) {
          handle.group.position.x = nx;
          handle.group.position.z = nz;
        }
        this.callbacks.onMovePart(this.draggingPartId, nx, nz);
      }
      return;
    }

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

    if (this.mode === "wire" && this.wireStartPinKey && this.project) {
      const { partId, pinId } = parsePinKey(this.wireStartPinKey);
      const startPart = this.project.parts.find((p) => p.id === partId);
      if (startPart) {
        const startPos = getPinWorldPos(startPart, pinId);
        const endPos = pinHit?.worldPos ?? this.getGroundPoint();
        if (endPos) {
          const geo = this.buildCatenaryTubeGeometry(startPos, endPos);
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
    this.cameraLerpPos = null;

    // Interactive 3D actuators (buttons, pots, sonar obstacle target, board reset, PSU rocker switch)
    const inter = this.pickInteractive();
    if (inter) {
      if (inter.action === "drag-sonar-target") {
        this.draggingSonarId = inter.partId;
        if (this.controls) this.controls.enabled = false;
        return;
      }
      if (inter.action === "toggle-psu") {
        this.callbacks.onToggleSupply(inter.partId);
        return;
      }
      if (inter.action === "reset-board" && this.running) {
        const handle = this.partHandles.get(inter.partId);
        if (handle) handle.anim.resetPressUntil = performance.now() + 180;
        this.callbacks.onResetBoard(inter.partId);
        return;
      }
      if (this.running && inter.action === "press-button") {
        this.activeButtonId = inter.partId;
        if (this.controls) this.controls.enabled = false;
        this.callbacks.onButtonChange(inter.partId, true);
        return;
      }
      if (this.running && inter.action === "drag-pot") {
        const part = this.project?.parts.find((p) => p.id === inter.partId);
        const curPos = this.sim?.potPositions[inter.partId] ?? Number(part?.params.position ?? 0.5);
        this.draggingPot = { partId: inter.partId, startX: ev.clientX, startPos: curPos };
        if (this.controls) this.controls.enabled = false;
        return;
      }
    }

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
        this.lastDragPos.set(part.x, part.z);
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
    if (this.draggingPot) this.draggingPot = null;
    if (this.draggingSonarId) this.draggingSonarId = null;
    if (this.draggingPartId) this.draggingPartId = null;
    if (this.controls) this.controls.enabled = true;
  };

  private animate = (): void => {
    this.rafId = requestAnimationFrame(this.animate);
    const dt = Math.min(0.05, this.clock.getDelta() || 1 / 60);
    const t = this.clock.elapsedTime;

    // Smooth damped camera framing
    if (this.cameraLerpTarget && this.controls) {
      const alpha = 1 - Math.exp(-8 * dt);
      this.controls.target.lerp(this.cameraLerpTarget, alpha);
      if (this.cameraLerpPos) {
        this.camera.position.lerp(this.cameraLerpPos, alpha);
      }
      if (
        this.controls.target.distanceTo(this.cameraLerpTarget) < 0.06 &&
        (!this.cameraLerpPos || this.camera.position.distanceTo(this.cameraLerpPos) < 0.1)
      ) {
        this.cameraLerpTarget = null;
        this.cameraLerpPos = null;
      }
    }

    // Pulse fault rings + step smooth per-part physics (servos, buttons, pots, drop-settle, rotation)
    const pulseOpacity = 0.55 + 0.4 * Math.sin(t * 5);
    if (this.project && this.electrical) {
      for (const p of this.project.parts) {
        const h = this.partHandles.get(p.id);
        if (!h) continue;
        if (h.faultRing.visible) {
          (h.faultRing.material as THREE.MeshBasicMaterial).opacity = pulseOpacity;
        }
        // Drop-in settle spring
        if (h.dropSpring.value !== 0 || h.dropSpring.velocity !== 0) {
          const y = stepSpring(h.dropSpring, 0, 260, 20, dt);
          h.group.position.y = Math.max(0, y);
        }
        // Smooth shortest-arc 90-deg rotation spring
        const deltaDeg = shortestAngleDeltaDeg(h.rotSpring.value, p.rotationY);
        if (Math.abs(deltaDeg) > 0.05 || Math.abs(h.rotSpring.velocity) > 0.1) {
          const deg = stepSpring(h.rotSpring, h.rotSpring.value + deltaDeg, 260, 24, dt);
          h.group.rotation.y = (deg * Math.PI) / 180;
        }
        updatePartVisual(h, p, this.sim, this.electrical, t, dt);
      }
    }

    // Step damped spring sway on any excited jumper wires
    for (const wv of this.wireVisuals.values()) {
      const active =
        Math.abs(wv.swayX.value) > 0.002 ||
        Math.abs(wv.swayX.velocity) > 0.01 ||
        Math.abs(wv.swayZ.value) > 0.002 ||
        Math.abs(wv.swayZ.velocity) > 0.01;
      if (active) {
        const sx = stepSpring(wv.swayX, 0, 120, 10, dt);
        const sz = stepSpring(wv.swayZ, 0, 120, 10, dt);
        const nextGeo = this.buildCatenaryTubeGeometry(wv.startPos, wv.endPos, sx, sz);
        wv.tube.geometry.dispose();
        wv.tube.geometry = nextGeo;
      }
    }

    this.stepParticles(dt);

    this.controls?.update();
    if (this.renderer) {
      this.renderer.render(this.scene, this.camera);
    }
  };
}
