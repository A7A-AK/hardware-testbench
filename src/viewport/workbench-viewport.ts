import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { getPartDef, getPinDef, parsePinKey, pinKey } from "../catalog/parts";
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

export interface PerformanceStats {
  fps: number;
  frameMs: number;
  drawCalls: number;
}

export interface WireStartInfo {
  pinKey: string;
  label: string;
}

export function isValidPinEndpoint(parts: PartInstance[], key: string): boolean {
  const { partId, pinId } = parsePinKey(key);
  if (!partId || !pinId) return false;
  const part = parts.find((p) => p.id === partId);
  return Boolean(part && getPinDef(part.type, pinId));
}

export function findNearestPinCandidate<T extends { screenX: number; screenY: number }>(
  tapX: number,
  tapY: number,
  candidates: T[],
  radiusPx: number
): T | null {
  let best: T | null = null;
  let bestDistSq = radiusPx * radiusPx;
  for (const c of candidates) {
    const dx = c.screenX - tapX;
    const dy = c.screenY - tapY;
    const dSq = dx * dx + dy * dy;
    if (dSq <= bestDistSq) {
      bestDistSq = dSq;
      best = c;
    }
  }
  return best;
}

export interface ViewportCallbacks {
  onSelectPart: (partId: string | null) => void;
  onSelectWire: (wireId: string | null) => void;
  onMovePart: (partId: string, x: number, z: number) => void;
  onCreateWire: (fromKey: string, toKey: string, color: string) => void;
  onWireStartChange?: (info: WireStartInfo | null) => void;
  onHoverPin: (info: HoverPinInfo | null) => void;
  onButtonChange: (partId: string, pressed: boolean) => void;
  onPotChange: (partId: string, position: number) => void;
  onResetBoard: (partId: string) => void;
  onToggleSupply: (partId: string) => void;
  onSonarDistanceChange: (partId: string, distanceCm: number) => void;
  onPerfStats?: (stats: PerformanceStats) => void;
}

interface WireVisual {
  tube: THREE.Mesh;
  swayX: SpringState;
  swayZ: SpringState;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
}

interface PooledParticle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  kind: "smoke" | "spark";
}

function disposeMaterial(mat: THREE.Material): void {
  if (mat.userData?.shared) return;
  const std = mat as THREE.MeshStandardMaterial;
  if (std.map && !std.map.userData?.shared && typeof std.map.dispose === "function") {
    std.map.dispose();
  }
  mat.dispose();
}

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && !mesh.geometry.userData?.shared && typeof mesh.geometry.dispose === "function") {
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
DUPONT_GEO.userData.shared = true;
const DUPONT_MAT = new THREE.MeshStandardMaterial({ color: 0x15171d, roughness: 0.65 });
DUPONT_MAT.userData.shared = true;

const PARTICLE_GEO = new THREE.SphereGeometry(0.11, 6, 6);
PARTICLE_GEO.userData.shared = true;
const MAX_PARTICLES = 32;

export class WorkbenchViewport {
  private container: HTMLElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(42, 1, 0.1, 180);
  private controls: OrbitControls | null = null;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private pointerClientX = 0;
  private pointerClientY = 0;
  private hoverDirty = false;
  private isOrbiting = false;
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  private partHandles = new Map<string, PartMeshHandle>();
  private partVisualKeys = new Map<string, string>();
  private animatedPartIds: string[] = [];
  private cachedPinTargets: THREE.Object3D[] = [];
  private cachedPartGroups: THREE.Object3D[] = [];

  private wireVisuals = new Map<string, WireVisual>();
  private cachedWireMeshes: THREE.Object3D[] = [];
  private dupontInstanced: THREE.InstancedMesh | null = null;
  private lastWireSignature = "";
  private lastFaultMarkerKey = "";
  private previewWireMesh: THREE.Mesh | null = null;
  private previewWireMat = new THREE.MeshBasicMaterial({ color: 0x3b82f6, transparent: true, opacity: 0.75 });
  private hoverHalo: THREE.Mesh;
  private wireStartRing: THREE.Mesh;
  private faultPinMarkers = new THREE.Group();
  private activePointers = new Set<number>();

  // Zero-allocation instanced particle pools (2 draw calls total)
  private smokeInstanced: THREE.InstancedMesh;
  private sparkInstanced: THREE.InstancedMesh;
  private particlePool: PooledParticle[] = [];
  private particleSpawnAccum = 0;
  private particleDummy = new THREE.Object3D();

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
  private shadowsDirty = true;
  private lastShadowUpdateMs = 0;

  // Rolling FPS telemetry + adaptive DPR guard
  private perfFrames = 0;
  private perfRenderMsAccum = 0;
  private perfWindowStart = 0;
  private currentPixelRatio = 1.5;

  private rafId = 0;
  private clock = new THREE.Clock();
  private callbacks: ViewportCallbacks;

  constructor(callbacks: ViewportCallbacks) {
    this.callbacks = callbacks;
    // Cool dark slate studio backdrop contrasting clearly against dark PCBs and bright components
    this.scene.background = new THREE.Color(0x131720);
    this.scene.fog = new THREE.FogExp2(0x131720, 0.009);

    // Bright, crisp 3-point + bounce workshop lighting
    const hemi = new THREE.HemisphereLight(0xf1f5ff, 0x354052, 1.25);
    this.scene.add(hemi);

    const dir = new THREE.DirectionalLight(0xfffcf5, 1.55);
    dir.position.set(11, 23, 14);
    dir.castShadow = true;
    dir.shadow.mapSize.set(1024, 1024);
    dir.shadow.bias = -0.0005;
    dir.shadow.camera.left = -22;
    dir.shadow.camera.right = 22;
    dir.shadow.camera.top = 22;
    dir.shadow.camera.bottom = -22;
    this.scene.add(dir);

    const rim = new THREE.DirectionalLight(0x93c5fd, 0.65);
    rim.position.set(-15, 12, -13);
    this.scene.add(rim);

    const frontFill = new THREE.DirectionalLight(0xe0e7ff, 0.45);
    frontFill.position.set(0, 9, 18);
    this.scene.add(frontFill);

    // Outer workbench surface + high-contrast ESD anti-static silicone work mat
    const outerDesk = new THREE.Mesh(
      new THREE.PlaneGeometry(96, 96),
      new THREE.MeshStandardMaterial({ color: 0x161b25, roughness: 0.92, metalness: 0.05 })
    );
    outerDesk.rotation.x = -Math.PI / 2;
    outerDesk.position.y = -0.02;
    this.scene.add(outerDesk);

    const esdMat = new THREE.Mesh(
      new THREE.BoxGeometry(38, 0.04, 26),
      new THREE.MeshStandardMaterial({ color: 0x262f3e, roughness: 0.86, metalness: 0.04 })
    );
    esdMat.position.y = -0.02;
    esdMat.receiveShadow = true;
    this.scene.add(esdMat);

    // Crisp rectangular ESD mat grid + border (stays strictly inside the mat)
    const gridPts: number[] = [];
    for (let x = -18; x <= 18; x += 1) {
      gridPts.push(x, 0.008, -12, x, 0.008, 12);
    }
    for (let z = -12; z <= 12; z += 1) {
      gridPts.push(-18, 0.008, z, 18, 0.008, z);
    }
    const gridGeo = new THREE.BufferGeometry();
    gridGeo.setAttribute("position", new THREE.Float32BufferAttribute(gridPts, 3));
    const matGrid = new THREE.LineSegments(gridGeo, new THREE.LineBasicMaterial({ color: 0x364257 }));
    this.scene.add(matGrid);

    const matBorder = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-18.5, 0.01, -12.5),
        new THREE.Vector3(18.5, 0.01, -12.5),
        new THREE.Vector3(18.5, 0.01, 12.5),
        new THREE.Vector3(-18.5, 0.01, 12.5),
      ]),
      new THREE.LineBasicMaterial({ color: 0x52627c })
    );
    this.scene.add(matBorder);

    this.hoverHalo = new THREE.Mesh(
      new THREE.RingGeometry(0.11, 0.21, 20),
      new THREE.MeshBasicMaterial({ color: 0xa5b4fc, side: THREE.DoubleSide })
    );
    this.hoverHalo.rotation.x = -Math.PI / 2;
    this.hoverHalo.visible = false;
    this.scene.add(this.hoverHalo);

    this.wireStartRing = new THREE.Mesh(
      new THREE.RingGeometry(0.14, 0.26, 20),
      new THREE.MeshBasicMaterial({ color: 0x828fff, side: THREE.DoubleSide })
    );
    this.wireStartRing.rotation.x = -Math.PI / 2;
    this.wireStartRing.visible = false;
    this.scene.add(this.wireStartRing);

    this.scene.add(this.faultPinMarkers);

    // Pre-allocated InstancedMesh particle pools (zero GC during burnout/shorts)
    const smokeMat = new THREE.MeshBasicMaterial({ color: 0x454a57, transparent: true, opacity: 0.45 });
    const sparkMat = new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.95 });
    this.smokeInstanced = new THREE.InstancedMesh(PARTICLE_GEO, smokeMat, MAX_PARTICLES);
    this.sparkInstanced = new THREE.InstancedMesh(PARTICLE_GEO, sparkMat, MAX_PARTICLES);
    this.smokeInstanced.count = 0;
    this.sparkInstanced.count = 0;
    this.smokeInstanced.frustumCulled = false;
    this.sparkInstanced.frustumCulled = false;
    this.scene.add(this.smokeInstanced, this.sparkInstanced);

    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particlePool.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        maxAge: 1,
        kind: "smoke",
      });
    }

    this.camera.position.set(0, 15.5, 16.5);
    this.camera.lookAt(0, 0, 0);
  }

  mount(container: HTMLElement): void {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
      stencil: false,
    });
    this.currentPixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    this.renderer.setPixelRatio(this.currentPixelRatio);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.setSize(container.clientWidth || 800, container.clientHeight || 600);
    container.innerHTML = "";
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.46;
    this.controls.minDistance = 4;
    this.controls.maxDistance = 46;
    this.controls.target.set(0, 0, 0);
    this.controls.addEventListener("start", () => {
      this.isOrbiting = true;
      this.hoverHalo.visible = false;
      this.callbacks.onHoverPin(null);
    });
    this.controls.addEventListener("end", () => {
      this.isOrbiting = false;
    });

    const dom = this.renderer.domElement;
    dom.addEventListener("pointermove", this.handlePointerMove, { passive: true });
    dom.addEventListener("pointerdown", this.handlePointerDown);
    window.addEventListener("pointerup", this.handlePointerUp);
    window.addEventListener("pointercancel", this.handlePointerUp);
    window.addEventListener("resize", this.resize);

    this.resize();
    this.perfWindowStart = performance.now();
    this.clock.start();
    this.animate();
  }

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener("pointerup", this.handlePointerUp);
    window.removeEventListener("pointercancel", this.handlePointerUp);
    window.removeEventListener("resize", this.resize);
    this.activePointers.clear();
    this.cancelWire();
    this.previewWireMat.dispose();
    this.scene.remove(this.hoverHalo, this.wireStartRing);
    disposeObject3D(this.hoverHalo);
    disposeObject3D(this.wireStartRing);
    for (const h of this.partHandles.values()) {
      this.scene.remove(h.group);
      disposeObject3D(h.group);
    }
    this.partHandles.clear();
    this.partVisualKeys.clear();
    for (const wv of this.wireVisuals.values()) {
      this.scene.remove(wv.tube);
      disposeObject3D(wv.tube);
    }
    this.wireVisuals.clear();
    if (this.dupontInstanced) {
      this.scene.remove(this.dupontInstanced);
      this.dupontInstanced.dispose();
      this.dupontInstanced = null;
    }
    this.scene.remove(this.smokeInstanced, this.sparkInstanced);
    (this.smokeInstanced.material as THREE.Material).dispose();
    (this.sparkInstanced.material as THREE.Material).dispose();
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

  private markShadowsDirty(): void {
    this.shadowsDirty = true;
  }

  private rebuildRaycastCaches(): void {
    const pins: THREE.Object3D[] = [];
    const groups: THREE.Object3D[] = [];
    const animIds: string[] = [];
    for (const h of this.partHandles.values()) {
      groups.push(h.group);
      for (const pm of h.pinMeshes.values()) pins.push(pm);
      if (h.breadboardInstanced) pins.push(h.breadboardInstanced);
      if (h.partType !== "breadboard-half") {
        animIds.push(h.partId);
      }
    }
    this.cachedPinTargets = pins;
    this.cachedPartGroups = groups;
    this.animatedPartIds = animIds;
  }

  setMode(mode: InteractionMode): void {
    this.mode = mode;
    if (mode !== "wire") this.cancelWire();
    const s = mode === "wire" ? 1.25 : 1.0;
    for (const h of this.partHandles.values()) {
      for (const pm of h.pinMeshes.values()) {
        pm.scale.set(s, s, s);
      }
    }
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
    const hadStart = this.wireStartPinKey !== null;
    this.wireStartPinKey = null;
    this.wireStartRing.visible = false;
    if (this.previewWireMesh) {
      this.scene.remove(this.previewWireMesh);
      this.previewWireMesh.geometry.dispose();
      this.previewWireMesh = null;
    }
    if (hadStart) {
      this.callbacks.onWireStartChange?.(null);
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

    // Clear pending wire start if the project changed or its source part/pin was removed
    if (this.wireStartPinKey && (isInitialLoad || !isValidPinEndpoint(project.parts, this.wireStartPinKey))) {
      this.cancelWire();
    }

    const nextIds = new Set(project.parts.map((p) => p.id));
    let structureChanged = false;

    for (const [id, handle] of this.partHandles.entries()) {
      if (!nextIds.has(id)) {
        this.scene.remove(handle.group);
        disposeObject3D(handle.group);
        this.partHandles.delete(id);
        this.partVisualKeys.delete(id);
        structureChanged = true;
      }
    }

    const t = this.clock.elapsedTime;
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
        if (!isInitialLoad && !existing) {
          handle.dropSpring = { value: 1.4, velocity: 0 };
          handle.group.position.y = 1.4;
        }
        this.scene.add(handle.group);
        this.partHandles.set(part.id, handle);
        this.partVisualKeys.set(part.id, visKey);
        updatePartVisual(handle, part, this.sim, electrical, t, 1 / 60);
        structureChanged = true;
      } else {
        if (existing.group.position.x !== part.x || existing.group.position.z !== part.z) {
          existing.group.position.x = part.x;
          existing.group.position.z = part.z;
          this.markShadowsDirty();
        }
        existing.selectionRing.visible = part.id === this.selectedPartId;
        updatePartVisual(existing, part, this.sim, electrical, t, 1 / 60);
      }
    }

    if (structureChanged) {
      this.rebuildRaycastCaches();
      this.markShadowsDirty();
    }

    const wireSig =
      project.parts.map((p) => `${p.id}@${p.x.toFixed(3)},${p.z.toFixed(3)},${p.rotationY}`).join("|") +
      "::" +
      project.wires.map((w) => `${w.id}:${w.from}>${w.to}:${w.color}`).join("|");
    if (wireSig !== this.lastWireSignature) {
      this.lastWireSignature = wireSig;
      this.rebuildWires();
      this.markShadowsDirty();
    }

    this.applyFaultHighlights();
  }

  updateVisuals(sim: SimulationSnapshot | null, electrical: ElectricalReport): void {
    this.sim = sim;
    this.electrical = electrical;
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
      14
    );
    const vecs = rawPts.map((p) => new THREE.Vector3(p.x, p.y, p.z));
    const curve = new THREE.CatmullRomCurve3(vecs);
    return new THREE.TubeGeometry(curve, 16, 0.052, 6, false);
  }

  private rebuildWires(): void {
    const prevSways = new Map<string, { swayX: SpringState; swayZ: SpringState }>();
    for (const [id, wv] of this.wireVisuals.entries()) {
      prevSways.set(id, { swayX: wv.swayX, swayZ: wv.swayZ });
      this.scene.remove(wv.tube);
      disposeObject3D(wv.tube);
    }
    this.wireVisuals.clear();
    if (this.dupontInstanced) {
      this.scene.remove(this.dupontInstanced);
      this.dupontInstanced.dispose();
      this.dupontInstanced = null;
    }
    this.cachedWireMeshes = [];
    if (!this.project || this.project.wires.length === 0) return;

    const partMap = new Map(this.project.parts.map((p) => [p.id, p]));
    const bootPositions: THREE.Vector3[] = [];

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

      const geo = this.buildCatenaryTubeGeometry(start, end, swayX.value, swayZ.value);
      const mat = new THREE.MeshStandardMaterial({
        color: w.color,
        roughness: 0.42,
        metalness: 0.1,
      });
      const tube = new THREE.Mesh(geo, mat);
      tube.castShadow = true;
      tube.userData = { kind: "wire", wireId: w.id, baseColor: w.color };
      this.scene.add(tube);

      bootPositions.push(
        new THREE.Vector3(start.x, start.y + 0.15, start.z),
        new THREE.Vector3(end.x, end.y + 0.15, end.z)
      );

      this.wireVisuals.set(w.id, { tube, swayX, swayZ, startPos: start, endPos: end });
      this.cachedWireMeshes.push(tube);
    }

    // Single InstancedMesh for ALL DuPont wire boots + silver crimp collars (1 draw call!)
    if (bootPositions.length > 0) {
      const inst = new THREE.InstancedMesh(DUPONT_GEO, DUPONT_MAT, bootPositions.length);
      const dummy = new THREE.Object3D();
      bootPositions.forEach((pos, idx) => {
        dummy.position.set(pos.x, pos.y + 0.05, pos.z);
        dummy.updateMatrix();
        inst.setMatrixAt(idx, dummy.matrix);
      });
      inst.instanceMatrix.needsUpdate = true;
      this.scene.add(inst);
      this.dupontInstanced = inst;
    }

    this.refreshWireHighlight();
  }

  private exciteConnectedWires(partId: string, impulseX: number, impulseZ: number): void {
    if (!this.project) return;
    for (const w of this.project.wires) {
      if (w.from.startsWith(`${partId}:`) || w.to.startsWith(`${partId}:`)) {
        const wv = this.wireVisuals.get(w.id);
        if (wv) {
          wv.swayX.velocity = Math.max(-4, Math.min(4, wv.swayX.velocity - impulseX * 10));
          wv.swayZ.velocity = Math.max(-4, Math.min(4, wv.swayZ.velocity - impulseZ * 10));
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
            new THREE.RingGeometry(0.14, 0.25, 16),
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

  private spawnFaultParticle(x: number, y: number, z: number, kind: "smoke" | "spark"): void {
    const slot = this.particlePool.find((p) => !p.active);
    if (!slot) return;
    slot.active = true;
    slot.kind = kind;
    slot.age = 0;
    slot.maxAge = kind === "smoke" ? 1.35 : 0.45;
    slot.pos.set(x, y, z);
    if (kind === "smoke") {
      slot.vel.set((Math.random() - 0.5) * 0.35, 0.9 + Math.random() * 0.5, (Math.random() - 0.5) * 0.35);
    } else {
      slot.vel.set((Math.random() - 0.5) * 2.4, 1.5 + Math.random() * 1.4, (Math.random() - 0.5) * 2.4);
    }
  }

  private stepParticles(dt: number): void {
    if (this.project && this.electrical) {
      this.particleSpawnAccum += dt;
      if (this.particleSpawnAccum >= 0.16) {
        this.particleSpawnAccum = 0;
        for (const p of this.project.parts) {
          const st = this.electrical.componentStates[p.id];
          if (p.type === "led" && st?.burnedOut) {
            this.spawnFaultParticle(p.x, 0.88, p.z, "smoke");
            if (Math.random() < 0.35) this.spawnFaultParticle(p.x, 0.78, p.z, "spark");
          }
        }
        for (const d of this.electrical.diagnostics) {
          if (d.code === "SHORT_CIRCUIT" && d.partIds[0]) {
            const p = this.project.parts.find((x) => x.id === d.partIds[0]);
            if (p && Math.random() < 0.45) this.spawnFaultParticle(p.x, 1.0, p.z, "spark");
          }
        }
      }
    }

    let smokeCount = 0;
    let sparkCount = 0;
    const dummy = this.particleDummy;

    for (const pt of this.particlePool) {
      if (!pt.active) continue;
      pt.age += dt;
      if (pt.age >= pt.maxAge) {
        pt.active = false;
        continue;
      }
      const frac = pt.age / pt.maxAge;
      if (pt.kind === "spark") {
        pt.vel.y -= 6.5 * dt;
      }
      pt.pos.addScaledVector(pt.vel, dt);
      dummy.position.copy(pt.pos);
      const s = pt.kind === "smoke" ? (0.9 + frac * 1.8) * (1 - frac * 0.4) : 0.45 * (1 - frac);
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      if (pt.kind === "smoke") {
        this.smokeInstanced.setMatrixAt(smokeCount++, dummy.matrix);
      } else {
        this.sparkInstanced.setMatrixAt(sparkCount++, dummy.matrix);
      }
    }

    this.smokeInstanced.count = smokeCount;
    this.sparkInstanced.count = sparkCount;
    if (smokeCount > 0) this.smokeInstanced.instanceMatrix.needsUpdate = true;
    if (sparkCount > 0) this.sparkInstanced.instanceMatrix.needsUpdate = true;
  }

  private updatePointer(ev: PointerEvent): void {
    if (!this.renderer) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    this.pointerClientX = ev.clientX;
    this.pointerClientY = ev.clientY;
  }

  private pickPin(isTouch = false): { partId: string; pinId: string; worldPos: THREE.Vector3 } | null {
    if (!this.project || this.cachedPinTargets.length === 0) return null;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.cachedPinTargets, true);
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

    // Touch-friendly 26px screen-space proximity fallback when raycast misses tiny pins
    if (isTouch && this.renderer) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      const candidates: Array<{
        partId: string;
        pinId: string;
        worldPos: THREE.Vector3;
        screenX: number;
        screenY: number;
      }> = [];
      const proj = new THREE.Vector3();
      for (const part of this.project.parts) {
        const def = getPartDef(part.type);
        for (const pin of def.pins) {
          const worldPos = getPinWorldPos(part, pin.id);
          proj.copy(worldPos).project(this.camera);
          if (proj.z < -1 || proj.z > 1) continue;
          candidates.push({
            partId: part.id,
            pinId: pin.id,
            worldPos,
            screenX: rect.left + (proj.x * 0.5 + 0.5) * rect.width,
            screenY: rect.top + (-proj.y * 0.5 + 0.5) * rect.height,
          });
        }
      }
      const nearest = findNearestPinCandidate(this.pointerClientX, this.pointerClientY, candidates, 26);
      if (nearest) {
        return { partId: nearest.partId, pinId: nearest.pinId, worldPos: nearest.worldPos };
      }
    }
    return null;
  }

  private pickInteractive(): { action: string; partId: string } | null {
    if (this.cachedPartGroups.length === 0) return null;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.cachedPartGroups, true);
    for (const hit of hits) {
      const ud = hit.object.userData;
      if (ud?.kind === "part-interactive" && ud.action && ud.partId) {
        return { action: ud.action as string, partId: ud.partId as string };
      }
    }
    return null;
  }

  private pickWire(): string | null {
    if (this.cachedWireMeshes.length === 0) return null;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.cachedWireMeshes, false);
    if (hits.length > 0) {
      return (hits[0]!.object.userData?.wireId as string) ?? null;
    }
    return null;
  }

  private pickPart(): PartInstance | null {
    if (!this.project || this.cachedPartGroups.length === 0) return null;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.cachedPartGroups, true);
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

  private processHoverOncePerFrame(): void {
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
          screenX: this.pointerClientX,
          screenY: this.pointerClientY,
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
  }

  private handlePointerMove = (ev: PointerEvent): void => {
    this.updatePointer(ev);

    if (this.draggingPot) {
      const dx = (ev.clientX - this.draggingPot.startX) / 140;
      const nextPos = Math.max(0, Math.min(1, this.draggingPot.startPos + dx));
      this.callbacks.onPotChange(this.draggingPot.partId, nextPos);
      return;
    }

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
          const handle = this.partHandles.get(this.draggingPartId);
          if (handle) {
            handle.group.position.x = nx;
            handle.group.position.z = nz;
          }
          this.callbacks.onMovePart(this.draggingPartId, nx, nz);
        }
      }
      return;
    }

    // Defer hover raycasting to once per animation frame (never on touch or 250 Hz storms)
    if (!this.isOrbiting && ev.pointerType !== "touch") {
      this.hoverDirty = true;
    }
  };

  private cancelActiveDrags(): void {
    if (this.activeButtonId) {
      this.callbacks.onButtonChange(this.activeButtonId, false);
      this.activeButtonId = null;
    }
    this.draggingPot = null;
    this.draggingSonarId = null;
    this.draggingPartId = null;
    if (this.controls) this.controls.enabled = true;
  }

  private handlePointerDown = (ev: PointerEvent): void => {
    if (ev.pointerType === "mouse" && ev.button !== 0) return;
    this.activePointers.add(ev.pointerId);

    // Multi-touch pinch/pan always wins over single-finger part/control drags
    if (this.activePointers.size >= 2) {
      this.cancelActiveDrags();
      return;
    }

    const isTouch = ev.pointerType === "touch";
    this.updatePointer(ev);
    this.cameraLerpTarget = null;
    this.cameraLerpPos = null;

    if (isTouch) {
      this.hoverHalo.visible = false;
      this.callbacks.onHoverPin(null);
    }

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
      const pinHit = this.pickPin(isTouch);
      if (pinHit) {
        const pk = pinKey(pinHit.partId, pinHit.pinId);
        if (!this.wireStartPinKey) {
          this.wireStartPinKey = pk;
          this.wireStartRing.position.set(pinHit.worldPos.x, pinHit.worldPos.y + 0.1, pinHit.worldPos.z);
          this.wireStartRing.visible = true;
          const part = this.project?.parts.find((p) => p.id === pinHit.partId);
          const pDef = part ? getPinDef(part.type, pinHit.pinId) : undefined;
          this.callbacks.onWireStartChange?.({
            pinKey: pk,
            label: `${part?.label ?? pinHit.partId}:${pDef?.label ?? pinHit.pinId}`,
          });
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
      const wasAlreadySelected = this.selectedPartId === part.id;
      this.callbacks.onSelectWire(null);
      this.callbacks.onSelectPart(part.id);
      // On touch, select first so single-finger orbit works smoothly; drag moves an already-selected part
      if (isTouch && !wasAlreadySelected) {
        return;
      }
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

  private handlePointerUp = (ev: PointerEvent): void => {
    this.activePointers.delete(ev.pointerId);
    this.cancelActiveDrags();
  };

  private animate = (): void => {
    this.rafId = requestAnimationFrame(this.animate);
    const frameStart = performance.now();
    const dt = Math.min(0.05, this.clock.getDelta() || 1 / 60);
    const t = this.clock.elapsedTime;

    if (this.hoverDirty && !this.isOrbiting) {
      this.hoverDirty = false;
      this.processHoverOncePerFrame();
    }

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

    const pulseOpacity = 0.55 + 0.4 * Math.sin(t * 5);
    if (this.project && this.electrical) {
      const partMap = new Map(this.project.parts.map((p) => [p.id, p]));
      for (const h of this.partHandles.values()) {
        const p = partMap.get(h.partId);
        if (!p) continue;
        if (h.faultRing.visible) {
          (h.faultRing.material as THREE.MeshBasicMaterial).opacity = pulseOpacity;
        }
        if (h.dropSpring.value !== 0 || h.dropSpring.velocity !== 0) {
          const y = stepSpring(h.dropSpring, 0, 260, 20, dt);
          h.group.position.y = Math.max(0, y);
          this.markShadowsDirty();
        }
        const deltaDeg = shortestAngleDeltaDeg(h.rotSpring.value, p.rotationY);
        if (Math.abs(deltaDeg) > 0.05 || Math.abs(h.rotSpring.velocity) > 0.1) {
          const deg = stepSpring(h.rotSpring, h.rotSpring.value + deltaDeg, 260, 24, dt);
          h.group.rotation.y = (deg * Math.PI) / 180;
          this.markShadowsDirty();
        }
      }
      // Only tick visual animations on non-static parts (skips breadboard)
      for (const id of this.animatedPartIds) {
        const h = this.partHandles.get(id);
        const p = partMap.get(id);
        if (h && p) {
          updatePartVisual(h, p, this.sim, this.electrical, t, dt);
        }
      }
    }

    for (const wv of this.wireVisuals.values()) {
      const active =
        Math.abs(wv.swayX.value) > 0.008 ||
        Math.abs(wv.swayX.velocity) > 0.02 ||
        Math.abs(wv.swayZ.value) > 0.008 ||
        Math.abs(wv.swayZ.velocity) > 0.02;
      if (active) {
        const sx = stepSpring(wv.swayX, 0, 120, 12, dt);
        const sz = stepSpring(wv.swayZ, 0, 120, 12, dt);
        const nextGeo = this.buildCatenaryTubeGeometry(wv.startPos, wv.endPos, sx, sz);
        wv.tube.geometry.dispose();
        wv.tube.geometry = nextGeo;
      }
    }

    this.stepParticles(dt);

    this.controls?.update();
    if (this.renderer) {
      // Update shadow map only when geometry actually moved (throttled to <= 15 Hz during drag)
      if (this.shadowsDirty && frameStart - this.lastShadowUpdateMs >= 66) {
        this.renderer.shadowMap.needsUpdate = true;
        this.shadowsDirty = false;
        this.lastShadowUpdateMs = frameStart;
      }
      this.renderer.render(this.scene, this.camera);
    }

    // Rolling 0.5s FPS & CPU frame-time meter + adaptive DPR guard
    const renderMs = performance.now() - frameStart;
    this.perfFrames++;
    this.perfRenderMsAccum += renderMs;
    const elapsedWindow = performance.now() - this.perfWindowStart;
    if (elapsedWindow >= 500) {
      const fps = Math.round((this.perfFrames * 1000) / elapsedWindow);
      const avgMs = Number((this.perfRenderMsAccum / this.perfFrames).toFixed(1));
      if (this.renderer && avgMs > 10 && this.currentPixelRatio > 1) {
        this.currentPixelRatio = 1;
        this.renderer.setPixelRatio(1);
      }
      this.callbacks.onPerfStats?.({
        fps,
        frameMs: avgMs,
        drawCalls: this.renderer?.info.render.calls ?? 0,
      });
      this.perfFrames = 0;
      this.perfRenderMsAccum = 0;
      this.perfWindowStart = performance.now();
    }
  };
}
