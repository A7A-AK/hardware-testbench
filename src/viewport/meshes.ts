import * as THREE from "three";
import { getPartDef, PITCH } from "../catalog/parts";
import type {
  ArmJointAngles,
  ElectricalReport,
  PartInstance,
  SimulationSnapshot,
} from "../types/circuit";
import {
  stepServoPhysics,
  stepSpring,
  type ServoPhysicsState,
  type SpringState,
} from "./physics";

const DIGIT_COLORS = [
  "#111827", // 0 black
  "#92400e", // 1 brown
  "#dc2626", // 2 red
  "#f97316", // 3 orange
  "#eab308", // 4 yellow
  "#16a34a", // 5 green
  "#2563eb", // 6 blue
  "#7c3aed", // 7 violet
  "#6b7280", // 8 grey
  "#f8fafc", // 9 white
];

const GOLD = "#d97706";

export function resistorColorBands(ohms: number): [string, string, string, string] {
  const safe = Math.max(10, Math.round(ohms));
  let exp = Math.floor(Math.log10(safe)) - 1;
  if (exp < 0) exp = 0;
  let sig = Math.round(safe / Math.pow(10, exp));
  if (sig >= 100) {
    sig = Math.round(sig / 10);
    exp += 1;
  }
  const d1 = Math.floor(sig / 10) % 10;
  const d2 = sig % 10;
  const mult = Math.max(0, Math.min(9, exp));
  return [DIGIT_COLORS[d1]!, DIGIT_COLORS[d2]!, DIGIT_COLORS[mult]!, GOLD];
}

// --- Shared Geometries & Materials (marked shared so disposeObject3D never frees them) ---
function markShared<T extends { userData: Record<string, unknown> }>(obj: T): T {
  obj.userData.shared = true;
  return obj;
}

const SHARED_GEO = {
  // Larger, clearer chamfered square header pin + high-contrast color collar
  pinPost: markShared(new THREE.BoxGeometry(0.068, 0.22, 0.068)),
  pinCollar: markShared(new THREE.CylinderGeometry(0.095, 0.105, 0.055, 10)),
  pinHit: markShared(new THREE.SphereGeometry(0.14, 6, 6)),
  mountPad: markShared(new THREE.CylinderGeometry(0.19, 0.19, 0.035, 12)),
  mountHole: markShared(new THREE.CylinderGeometry(0.105, 0.105, 0.045, 12)),
  icLeg: markShared(new THREE.BoxGeometry(0.06, 0.24, 0.06)),
  icspPin: markShared(new THREE.CylinderGeometry(0.036, 0.036, 0.34, 6)),
  bbHole: markShared(new THREE.BoxGeometry(0.13, 0.055, 0.13)),
  bbClip: markShared(new THREE.BoxGeometry(0.07, 0.02, 0.07)),
  ledFloorGlow: markShared(new THREE.PlaneGeometry(2.6, 2.6)),
  smdCap: markShared(new THREE.BoxGeometry(0.16, 0.09, 0.09)),
};

const SHARED_MAT = {
  // High-visibility metallic pins + color-coded role collars
  pinMetalGold: markShared(new THREE.MeshStandardMaterial({ color: 0xfacc15, metalness: 0.82, roughness: 0.2, emissive: 0x422006, emissiveIntensity: 0.2 })),
  pinMetalSilver: markShared(new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.85, roughness: 0.2 })),
  collarPower: markShared(new THREE.MeshStandardMaterial({ color: 0xf43f5e, roughness: 0.35, emissive: 0x881337, emissiveIntensity: 0.35 })),
  collarGround: markShared(new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.4 })),
  collarAnalog: markShared(new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.35, emissive: 0x78350f, emissiveIntensity: 0.25 })),
  collarI2c: markShared(new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.35, emissive: 0x0c4a6e, emissiveIntensity: 0.35 })),
  collarPwm: markShared(new THREE.MeshStandardMaterial({ color: 0x818cf8, roughness: 0.35, emissive: 0x312e81, emissiveIntensity: 0.3 })),
  collarDefault: markShared(new THREE.MeshStandardMaterial({ color: 0xd9b86c, roughness: 0.38 })),
  pinHit: markShared(new THREE.MeshBasicMaterial({ visible: false })),

  brass: markShared(new THREE.MeshStandardMaterial({ color: 0xe2b144, metalness: 0.84, roughness: 0.22 })),
  steel: markShared(new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.86, roughness: 0.2 })),
  silver: markShared(new THREE.MeshStandardMaterial({ color: 0xd8e0ea, metalness: 0.84, roughness: 0.22 })),
  gunmetal: markShared(new THREE.MeshStandardMaterial({ color: 0x2e3543, metalness: 0.5, roughness: 0.42 })),
  darkChassis: markShared(new THREE.MeshStandardMaterial({ color: 0x242934, roughness: 0.52, metalness: 0.18 })),
  headerBlack: markShared(new THREE.MeshStandardMaterial({ color: 0x161922, roughness: 0.58 })),
  icBody: markShared(new THREE.MeshStandardMaterial({ color: 0x1a1e26, roughness: 0.44 })),
  holeDark: markShared(new THREE.MeshStandardMaterial({ color: 0x0a0d12, roughness: 0.88 })),
  usbTongue: markShared(new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.4 })),
  bbHole: markShared(new THREE.MeshStandardMaterial({ color: 0x1e222b, roughness: 0.82 })),
  bbClip: markShared(new THREE.MeshStandardMaterial({ color: 0x9ca3af, metalness: 0.85, roughness: 0.28 })),
  whiteGear: markShared(new THREE.MeshStandardMaterial({ color: 0xf4f7fb, roughness: 0.38 })),
  hornWhite: markShared(new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.36 })),
  redPlastic: markShared(new THREE.MeshStandardMaterial({ color: 0xe11d48, roughness: 0.34 })),
  meshDark: markShared(new THREE.MeshStandardMaterial({ color: 0x1e2533, roughness: 0.82, metalness: 0.38 })),
  copperFlex: markShared(new THREE.MeshStandardMaterial({ color: 0xc2610c, metalness: 0.45, roughness: 0.4 })),
  smdBrown: markShared(new THREE.MeshStandardMaterial({ color: 0x92400e, roughness: 0.45 })),
};

let CACHED_RADIAL_GLOW_TEX: THREE.CanvasTexture | null = null;
function getRadialGlowTexture(): THREE.CanvasTexture | null {
  if (CACHED_RADIAL_GLOW_TEX) return CACHED_RADIAL_GLOW_TEX;
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
  grad.addColorStop(0, "rgba(255,255,255,0.92)");
  grad.addColorStop(0.35, "rgba(255,255,255,0.38)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.userData.shared = true;
  CACHED_RADIAL_GLOW_TEX = tex;
  return tex;
}

let CACHED_CONTACT_SHADOW_TEX: THREE.CanvasTexture | null = null;
function getContactShadowTexture(): THREE.CanvasTexture | null {
  if (CACHED_CONTACT_SHADOW_TEX) return CACHED_CONTACT_SHADOW_TEX;
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  const grad = ctx.createRadialGradient(32, 32, 10, 32, 32, 32);
  grad.addColorStop(0, "rgba(0,0,0,0.62)");
  grad.addColorStop(0.65, "rgba(0,0,0,0.36)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.userData.shared = true;
  CACHED_CONTACT_SHADOW_TEX = tex;
  return tex;
}

const STATIC_TEX_CACHE = new Map<string, THREE.CanvasTexture>();
function getCachedCanvasTexture(
  cacheKey: string,
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void
): THREE.CanvasTexture | null {
  const existing = STATIC_TEX_CACHE.get(cacheKey);
  if (existing) return existing;
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  draw(ctx, width, height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.userData.shared = true;
  STATIC_TEX_CACHE.set(cacheKey, tex);
  return tex;
}

export function pcbSurfaceColor(hasTexture: boolean, fallbackHex: number): number {
  return hasTexture ? 0xffffff : fallbackHex;
}

export function computeArmJointRadians(angles: ArmJointAngles): {
  baseYaw: number;
  shoulderPitch: number;
  elbowPitch: number;
  jawAngle: number;
} {
  const clamp = (v: number) => Math.max(0, Math.min(180, Number.isFinite(v) ? v : 90));
  const base = clamp(angles.base);
  const shoulder = clamp(angles.shoulder);
  const elbow = clamp(angles.elbow);
  const gripper = clamp(angles.gripper);
  return {
    baseYaw: -((base - 90) * Math.PI) / 180,
    shoulderPitch: ((shoulder - 90) * 0.7 * Math.PI) / 180,
    elbowPitch: ((elbow - 90) * 0.8 * Math.PI) / 180,
    jawAngle: (gripper / 180) * 0.55,
  };
}

export interface PartAnimRefs {
  ledDomeMat?: THREE.MeshStandardMaterial;
  ledHaloMat?: THREE.MeshBasicMaterial;
  ledHaloMesh?: THREE.Mesh;
  ledFloorGlowMat?: THREE.MeshBasicMaterial;
  ledBaseColor?: number;
  ledBrightnessSpring?: SpringState;
  resistorBodyMat?: THREE.MeshStandardMaterial;
  boardPwrLedMat?: THREE.MeshStandardMaterial;
  boardUserLedMat?: THREE.MeshStandardMaterial;
  boardTxLedMat?: THREE.MeshStandardMaterial;
  resetCap?: THREE.Mesh;
  resetSpring?: SpringState;
  resetPressUntil?: number;
  antennaGlowMat?: THREE.MeshStandardMaterial;
  rfRings?: THREE.Mesh[];
  servoHorn?: THREE.Group;
  servoPhysics?: ServoPhysicsState;
  motorWheel?: THREE.Group;
  l298nPowerLedMat?: THREE.MeshStandardMaterial;
  l298nEnaCap?: THREE.Mesh;
  l298nEnbCap?: THREE.Mesh;
  pcaPowerLedMat?: THREE.MeshStandardMaterial;
  armPowerLedMat?: THREE.MeshStandardMaterial;
  armPivots?: {
    base: THREE.Group;
    shoulder: THREE.Group;
    elbow: THREE.Group;
    jawL: THREE.Group;
    jawR: THREE.Group;
    physics: {
      base: ServoPhysicsState;
      shoulder: ServoPhysicsState;
      elbow: ServoPhysicsState;
      gripper: ServoPhysicsState;
    };
  };
  buzzerDisc?: THREE.Mesh;
  buzzerRings?: THREE.Mesh[];
  oledCanvas?: HTMLCanvasElement;
  oledTex?: THREE.CanvasTexture;
  lastOledBuf?: Uint8Array | null;
  lastOledPowered?: boolean;
  buttonCap?: THREE.Mesh;
  buttonSpring?: SpringState;
  potKnob?: THREE.Group;
  potSpring?: SpringState;
  psuCanvas?: HTMLCanvasElement;
  psuTex?: THREE.CanvasTexture;
  psuSwitch?: THREE.Mesh;
  psuSwitchSpring?: SpringState;
  psuCcLedMat?: THREE.MeshStandardMaterial;
  psuCvLedMat?: THREE.MeshStandardMaterial;
  lastPsuText?: string;
  sonarRings?: THREE.Mesh[];
  sonarTarget?: THREE.Group;
  sonarTargetCanvas?: HTMLCanvasElement;
  sonarTargetTex?: THREE.CanvasTexture;
  lastSonarDist?: number;
  dhtStatusLedMat?: THREE.MeshStandardMaterial;
}

export interface PartMeshHandle {
  partId: string;
  partType: PartInstance["type"];
  group: THREE.Group;
  pinMeshes: Map<string, THREE.Mesh>;
  breadboardInstanced?: THREE.InstancedMesh;
  breadboardPinIds?: string[];
  selectionRing: THREE.Mesh;
  faultRing: THREE.Mesh;
  anim: PartAnimRefs;
  rotSpring: SpringState;
  dropSpring: SpringState;
}

function makeRingMesh(w: number, d: number, color: number, y = 0.028): THREE.Mesh {
  const pad = 0.28;
  const shape = new THREE.Shape();
  const hw = w / 2 + pad;
  const hd = d / 2 + pad;
  shape.moveTo(-hw, -hd);
  shape.lineTo(hw, -hd);
  shape.lineTo(hw, hd);
  shape.lineTo(-hw, hd);
  shape.closePath();

  const hole = new THREE.Path();
  const iw = w / 2 + pad - 0.1;
  const id = d / 2 + pad - 0.1;
  hole.moveTo(-iw, -id);
  hole.lineTo(iw, -id);
  hole.lineTo(iw, id);
  hole.lineTo(-iw, id);
  hole.closePath();
  shape.holes.push(hole);

  const geo = new THREE.ShapeGeometry(shape);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.92,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = y;
  mesh.visible = false;
  return mesh;
}

function addContactShadow(group: THREE.Group, w: number, d: number): void {
  const tex = getContactShadowTexture();
  if (!tex) return;
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  });
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(w + 0.9, d + 0.9), mat);
  plane.rotation.x = -Math.PI / 2;
  plane.position.y = 0.014;
  group.add(plane);
}

function createPinMarker(
  partId: string,
  pinId: string,
  localPos: [number, number, number],
  role: string,
  capabilities: string[]
): THREE.Mesh {
  const collarMat =
    role === "power"
      ? SHARED_MAT.collarPower
      : role === "ground"
      ? SHARED_MAT.collarGround
      : capabilities.includes("i2c-sda") || capabilities.includes("i2c-scl")
      ? SHARED_MAT.collarI2c
      : role === "analog"
      ? SHARED_MAT.collarAnalog
      : capabilities.includes("pwm")
      ? SHARED_MAT.collarPwm
      : SHARED_MAT.collarDefault;

  const postMat = role === "ground" ? SHARED_MAT.pinMetalSilver : SHARED_MAT.pinMetalGold;

  // Bright gold/silver square header pin post sitting on a clearly color-coded collar ring
  const mesh = new THREE.Mesh(SHARED_GEO.pinPost, postMat);
  mesh.position.set(localPos[0], localPos[1] + 0.04, localPos[2]);
  mesh.userData = { kind: "pin", partId, pinId };

  const collar = new THREE.Mesh(SHARED_GEO.pinCollar, collarMat);
  collar.position.y = -0.08;
  collar.userData = { kind: "pin", partId, pinId };
  mesh.add(collar);

  const hit = new THREE.Mesh(SHARED_GEO.pinHit, SHARED_MAT.pinHit);
  hit.userData = { kind: "pin", partId, pinId };
  mesh.add(hit);
  return mesh;
}

function addMountingHoles(group: THREE.Group, positions: Array<[number, number]>, y: number): void {
  const pads = new THREE.InstancedMesh(SHARED_GEO.mountPad, SHARED_MAT.brass, positions.length);
  const holes = new THREE.InstancedMesh(SHARED_GEO.mountHole, SHARED_MAT.holeDark, positions.length);
  const dummy = new THREE.Object3D();
  positions.forEach(([x, z], i) => {
    dummy.position.set(x, y + 0.082, z);
    dummy.updateMatrix();
    pads.setMatrixAt(i, dummy.matrix);
    dummy.position.set(x, y + 0.087, z);
    dummy.updateMatrix();
    holes.setMatrixAt(i, dummy.matrix);
  });
  pads.instanceMatrix.needsUpdate = true;
  holes.instanceMatrix.needsUpdate = true;
  group.add(pads, holes);
}

export function sonarDistanceToLocalZ(distanceCm: number): number {
  const clamped = Math.max(2, Math.min(400, distanceCm));
  const norm = Math.sqrt((clamped - 2) / 398);
  return -(1.25 + norm * 5.2);
}

export function localZToSonarDistance(localZ: number): number {
  const dist = Math.max(1.25, Math.min(6.45, -localZ));
  const norm = (dist - 1.25) / 5.2;
  return Math.round(2 + norm * norm * 398);
}

export function buildPartMesh(instance: PartInstance): PartMeshHandle {
  const def = getPartDef(instance.type);
  const group = new THREE.Group();
  group.name = `part-${instance.id}`;
  group.userData = { kind: "part", partId: instance.id, partType: instance.type };

  const pinMeshes = new Map<string, THREE.Mesh>();
  const anim: PartAnimRefs = {};
  let breadboardInstanced: THREE.InstancedMesh | undefined;
  let breadboardPinIds: string[] | undefined;

  const w = def.sizeMm[0] / 10;
  const d = def.sizeMm[2] / 10;

  addContactShadow(group, w, d);

  if (instance.type === "arduino-uno") {
    // High-contrast authentic Arduino teal PCB with crisp per-pin silkscreen legends
    const tex = getCachedCanvasTexture("uno-pcb-v2", 1024, 768, (ctx, cw, ch) => {
      ctx.fillStyle = "#0f7c91";
      ctx.fillRect(0, 0, cw, ch);

      // Subtle copper traces
      ctx.strokeStyle = "#1693aa";
      ctx.lineWidth = 3;
      for (let i = 0; i < 14; i++) {
        ctx.beginPath();
        ctx.moveTo(410 + i * 38, 120);
        ctx.lineTo(410 + i * 38, 250);
        ctx.lineTo(520 + i * 24, 420);
        ctx.stroke();
      }

      // White board perimeter & header callout boxes
      ctx.strokeStyle = "#d9f9ff";
      ctx.lineWidth = 5;
      ctx.strokeRect(14, 14, cw - 28, ch - 28);

      // Brand wordmark
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 46px Inter, sans-serif";
      ctx.fillText("ARDUINO", 220, 305);
      ctx.fillStyle = "#e0f7fa";
      ctx.font = "700 34px Inter, sans-serif";
      ctx.fillText("UNO R3", 455, 305);
      ctx.font = "bold 20px monospace";
      ctx.fillStyle = "#b2ebf2";
      ctx.fillText("5V LOGIC · ATMEGA328P", 224, 342);

      // Exact top digital pin labels right below the header
      const topLabels = ["GND", "13", "12", "~11", "~10", "~9", "8", "", "7", "~6", "~5", "4", "~3", "2", "TX1", "RX0"];
      ctx.font = "bold 18px monospace";
      ctx.textAlign = "center";
      topLabels.forEach((lbl, idx) => {
        if (!lbl) return;
        const xNorm = idx < 7 ? (-0.508 + idx * PITCH) : (1.422 + (idx - 8) * PITCH);
        const px = ((xNorm + w / 2) / w) * cw;
        ctx.fillStyle = lbl === "GND" ? "#cbd5e1" : lbl.startsWith("~") ? "#e0e7ff" : "#ffffff";
        ctx.fillText(lbl, px, 126);
      });
      ctx.fillStyle = "#cffafe";
      ctx.font = "bold 19px monospace";
      ctx.fillText("DIGITAL (PWM ~)", 690, 158);

      // Exact bottom power & analog pin labels right above the header
      const pwrLabels: Array<[string, number, string]> = [
        ["3V3", -0.508, "#fda4af"],
        ["5V", -0.254, "#fecdd3"],
        ["GND", 0, "#cbd5e1"],
        ["GND", 0.254, "#cbd5e1"],
        ["VIN", 0.508, "#fda4af"],
      ];
      ctx.font = "bold 17px monospace";
      for (const [lbl, lx, col] of pwrLabels) {
        const px = ((lx + w / 2) / w) * cw;
        ctx.fillStyle = col;
        ctx.fillText(lbl, px, ch - 110);
      }
      ctx.fillStyle = "#cffafe";
      ctx.fillText("POWER", ((0 + w / 2) / w) * cw, ch - 142);

      for (let a = 0; a <= 5; a++) {
        const px = ((1.422 + a * PITCH + w / 2) / w) * cw;
        ctx.fillStyle = a >= 4 ? "#7dd3fc" : "#fef08a";
        ctx.fillText(`A${a}`, px, ch - 110);
      }
      ctx.fillStyle = "#fef08a";
      ctx.fillText("ANALOG IN (A4/SDA A5/SCL)", ((2.06 + w / 2) / w) * cw, ch - 142);

      ctx.textAlign = "left";
      ctx.fillStyle = "#fef08a";
      ctx.font = "bold 20px monospace";
      ctx.fillText("RESET", 155, 165);
      ctx.fillText("L", 448, 224);
      ctx.fillText("TX", 448, 304);
      ctx.fillText("ON", 796, 304);
    });

    const pcb = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.16, d),
      new THREE.MeshStandardMaterial({
        color: 0x108096,
        map: tex ?? undefined,
        roughness: 0.38,
        metalness: 0.14,
      })
    );
    pcb.position.y = 0.12;
    pcb.castShadow = true;
    pcb.receiveShadow = true;
    group.add(pcb);

    addMountingHoles(group, [[-2.95, -2.25], [2.95, -2.25], [-2.95, 2.25], [2.95, 2.25]], 0.12);

    // Sculpted USB-B Port with Recessed Opening & Inner White Tongue
    const usbShell = new THREE.Mesh(new THREE.BoxGeometry(1.58, 1.04, 1.18), SHARED_MAT.steel);
    usbShell.position.set(-w / 2 + 0.55, 0.72, -1.08);
    usbShell.castShadow = true;
    const usbCavity = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.68, 0.8), SHARED_MAT.holeDark);
    usbCavity.position.set(-w / 2 - 0.21, 0.72, -1.08);
    const usbTongue = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.24, 0.44), SHARED_MAT.usbTongue);
    usbTongue.position.set(-w / 2 - 0.21, 0.72, -1.08);
    group.add(usbShell, usbCavity, usbTongue);

    // Sculpted Barrel DC Power Jack with Cylindrical Bore & Center Brass Pin
    const barrel = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.96, 0.9), SHARED_MAT.darkChassis);
    barrel.position.set(-w / 2 + 0.52, 0.68, 1.56);
    barrel.castShadow = true;
    const barrelBore = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.1, 14), SHARED_MAT.holeDark);
    barrelBore.rotation.z = Math.PI / 2;
    barrelBore.position.set(-w / 2 - 0.14, 0.68, 1.56);
    const barrelPin = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.28, 10), SHARED_MAT.brass);
    barrelPin.rotation.z = Math.PI / 2;
    barrelPin.position.set(-w / 2 - 0.1, 0.68, 1.56);
    group.add(barrel, barrelBore, barrelPin);

    // ATmega16U2 USB Bridge QFP-32 + Voltage Regulator (SOT-223) + Capacitors + Crystal
    const usbIc = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.12, 0.62), SHARED_MAT.icBody);
    usbIc.position.set(-1.35, 0.26, -1.08);
    const regBody = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.16, 0.48), SHARED_MAT.icBody);
    regBody.position.set(-1.72, 0.28, 0.62);
    const regTab = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.08, 0.36), SHARED_MAT.steel);
    regTab.position.set(-1.95, 0.24, 0.62);
    group.add(usbIc, regBody, regTab);

    for (const cx of [-1.2, -0.55]) {
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.54, 14), SHARED_MAT.steel);
      cap.position.set(cx, 0.47, 1.45);
      const capBand = new THREE.Mesh(new THREE.CylinderGeometry(0.254, 0.254, 0.14, 14, 1, false, 0, Math.PI * 0.65), SHARED_MAT.headerBlack);
      capBand.position.set(cx, 0.63, 1.45);
      group.add(cap, capBand);
    }

    const xtal = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.26, 0.36), SHARED_MAT.steel);
    xtal.position.set(-1.05, 0.33, -0.15);
    group.add(xtal);

    // ATmega328P DIP-28 seated in socket with chip printing & 28 instanced silver pins
    const icSocket = new THREE.Mesh(new THREE.BoxGeometry(3.58, 0.16, 0.96), SHARED_MAT.headerBlack);
    icSocket.position.set(1.2, 0.26, 0.85);
    const icTex = getCachedCanvasTexture("atmega328p", 256, 64, (ctx, cw, ch) => {
      ctx.fillStyle = "#1c202a";
      ctx.fillRect(0, 0, cw, ch);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "bold 20px monospace";
      ctx.fillText("ATMEGA328P-PU", 42, 40);
    });
    const ic = new THREE.Mesh(
      new THREE.BoxGeometry(3.42, 0.26, 0.78),
      new THREE.MeshStandardMaterial({ color: 0x1d212b, map: icTex ?? undefined, roughness: 0.45 })
    );
    ic.position.set(1.2, 0.44, 0.85);
    ic.castShadow = true;
    group.add(icSocket, ic);

    const icLegs = new THREE.InstancedMesh(SHARED_GEO.icLeg, SHARED_MAT.silver, 28);
    const dummy = new THREE.Object3D();
    let legIdx = 0;
    for (let i = 0; i < 14; i++) {
      const lx = 1.2 - 1.56 + i * 0.24;
      for (const lz of [0.85 - 0.46, 0.85 + 0.46]) {
        dummy.position.set(lx, 0.3, lz);
        dummy.updateMatrix();
        icLegs.setMatrixAt(legIdx++, dummy.matrix);
      }
    }
    icLegs.instanceMatrix.needsUpdate = true;
    group.add(icLegs);

    const icspBase = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.14, 0.78), SHARED_MAT.headerBlack);
    icspBase.position.set(2.91, 0.24, 0);
    const icsp = new THREE.InstancedMesh(SHARED_GEO.icspPin, SHARED_MAT.brass, 6);
    let pinIdx = 0;
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 3; c++) {
        dummy.position.set(2.8 + r * 0.22, 0.38, -0.22 + c * 0.22);
        dummy.updateMatrix();
        icsp.setMatrixAt(pinIdx++, dummy.matrix);
      }
    }
    icsp.instanceMatrix.needsUpdate = true;
    group.add(icspBase, icsp);

    // Clickable Red Tactile Reset Button
    const resetBase = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.22, 0.48), SHARED_MAT.steel);
    resetBase.position.set(-2.05, 0.29, -2.02);
    const resetCap = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.18, 0.2, 14), SHARED_MAT.redPlastic);
    resetCap.position.set(-2.05, 0.44, -2.02);
    resetCap.userData = { kind: "part-interactive", action: "reset-board", partId: instance.id };
    group.add(resetBase, resetCap);
    anim.resetCap = resetCap;
    anim.resetSpring = { value: 0, velocity: 0 };

    // Prominent Female Header Strips (dark body with subtle beveled rim)
    const hTop1 = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.28, 0.32), SHARED_MAT.headerBlack);
    hTop1.position.set(0.254, 0.32, -2.35);
    const hTop2 = new THREE.Mesh(new THREE.BoxGeometry(2.08, 0.28, 0.32), SHARED_MAT.headerBlack);
    hTop2.position.set(2.31, 0.32, -2.35);
    const hBot1 = new THREE.Mesh(new THREE.BoxGeometry(1.34, 0.28, 0.32), SHARED_MAT.headerBlack);
    hBot1.position.set(0, 0.32, 2.35);
    const hBot2 = new THREE.Mesh(new THREE.BoxGeometry(1.58, 0.28, 0.32), SHARED_MAT.headerBlack);
    hBot2.position.set(2.06, 0.32, 2.35);
    group.add(hTop1, hTop2, hBot1, hBot2);

    // Bright SMD LEDs
    anim.boardPwrLedMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x22c55e, emissiveIntensity: 1.0 });
    const pwrLed = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.11, 0.14), anim.boardPwrLedMat);
    pwrLed.position.set(2.2, 0.24, -0.58);

    anim.boardUserLedMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0xf59e0b, emissiveIntensity: 0.06 });
    const d13Led = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.11, 0.14), anim.boardUserLedMat);
    d13Led.position.set(-0.25, 0.24, -1.42);

    anim.boardTxLedMat = new THREE.MeshStandardMaterial({ color: 0xfbbf24, emissive: 0xfbbf24, emissiveIntensity: 0.06 });
    const txLed = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.11, 0.14), anim.boardTxLedMat);
    txLed.position.set(-0.25, 0.24, -0.65);

    group.add(pwrLed, d13Led, txLed);
  } else if (instance.type === "esp32-devkit") {
    // High-contrast charcoal-slate PCB (#242a36) with crisp pin silkscreen for every single GPIO
    const tex = getCachedCanvasTexture("esp32-pcb-v2", 1024, 512, (ctx, cw, ch) => {
      ctx.fillStyle = "#222834";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#4b5568";
      ctx.lineWidth = 5;
      ctx.strokeRect(10, 10, cw - 20, ch - 20);

      // Pin labels along top & bottom rows
      const topLabels = ["3V3", "GND", "15", "2", "4", "16", "17", "5", "18", "19", "21", "22", "23"];
      const botLabels = ["VIN", "GND", "13", "12", "14", "27", "26", "25", "33", "32", "35", "34"];
      ctx.font = "bold 17px monospace";
      ctx.textAlign = "center";

      topLabels.forEach((lbl, idx) => {
        const lx = -1.524 + idx * PITCH;
        const px = ((lx + w / 2) / w) * cw;
        ctx.fillStyle = lbl === "3V3" ? "#fda4af" : lbl === "GND" ? "#cbd5e1" : lbl === "21" || lbl === "22" ? "#7dd3fc" : "#f8fafc";
        ctx.fillText(lbl, px, 114);
      });
      botLabels.forEach((lbl, idx) => {
        const lx = -1.524 + idx * PITCH;
        const px = ((lx + w / 2) / w) * cw;
        ctx.fillStyle = lbl === "VIN" ? "#fda4af" : lbl === "GND" ? "#cbd5e1" : lbl === "34" || lbl === "35" ? "#fde047" : "#f8fafc";
        ctx.fillText(lbl, px, ch - 96);
      });

      ctx.textAlign = "left";
      ctx.fillStyle = "#f1f5f9";
      ctx.font = "bold 28px Inter, sans-serif";
      ctx.fillText("ESP32 DEVKIT V1", 495, 244);
      ctx.font = "bold 18px monospace";
      ctx.fillStyle = "#93c5fd";
      ctx.fillText("3.3V · Wi-Fi + BLE", 498, 276);
      ctx.fillStyle = "#fde047";
      ctx.font = "bold 18px monospace";
      ctx.fillText("EN", 832, 168);
      ctx.fillText("BOOT", 815, ch - 150);
    });

    const pcb = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.16, d),
      new THREE.MeshStandardMaterial({ color: 0x262d3b, map: tex ?? undefined, roughness: 0.44 })
    );
    pcb.position.y = 0.14;
    pcb.castShadow = true;
    pcb.receiveShadow = true;
    group.add(pcb);

    addMountingHoles(group, [[2.45, -1.14], [2.45, 1.14]], 0.14);

    // Pin header shrouds
    const topShroud = new THREE.Mesh(new THREE.BoxGeometry(3.42, 0.22, 0.28), SHARED_MAT.headerBlack);
    topShroud.position.set(0, 0.28, -1.12);
    const botShroud = new THREE.Mesh(new THREE.BoxGeometry(3.16, 0.22, 0.28), SHARED_MAT.headerBlack);
    botShroud.position.set(-0.127, 0.28, 1.12);
    group.add(topShroud, botShroud);

    // Brushed Aluminum ESP-WROOM-32 RF Shield with Corner Solder Pads
    const shieldTex = getCachedCanvasTexture("esp32-shield-v2", 256, 256, (ctx, cw, ch) => {
      ctx.fillStyle = "#cfd6e0";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#94a3b8";
      ctx.lineWidth = 6;
      ctx.strokeRect(10, 10, cw - 20, ch - 20);
      ctx.fillStyle = "#0f172a";
      ctx.font = "bold 24px Inter, sans-serif";
      ctx.fillText("ESP-WROOM-32", 30, 114);
      ctx.font = "bold 15px monospace";
      ctx.fillStyle = "#334155";
      ctx.fillText("Wi-Fi · BLE 4.2", 52, 150);
      ctx.fillStyle = "#475569";
      ctx.font = "12px monospace";
      ctx.fillText("240MHz DUAL CORE", 58, 182);
    });
    const shield = new THREE.Mesh(
      new THREE.BoxGeometry(1.78, 0.36, 1.84),
      new THREE.MeshStandardMaterial({
        color: 0xdbe2ec,
        map: shieldTex ?? undefined,
        metalness: 0.78,
        roughness: 0.24,
      })
    );
    shield.position.set(-1.05, 0.4, 0);
    shield.castShadow = true;
    group.add(shield);

    // Gold Meander PCB Antenna + Expanding RF Wave Rings
    const antSub = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.05, 1.8), SHARED_MAT.holeDark);
    antSub.position.set(-2.3, 0.23, 0);
    group.add(antSub);

    anim.antennaGlowMat = new THREE.MeshStandardMaterial({
      color: 0xeab308,
      emissive: 0x38bdf8,
      emissiveIntensity: 0,
      metalness: 0.76,
      roughness: 0.22,
    });
    for (let i = 0; i < 4; i++) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.06, 0.12), anim.antennaGlowMat);
      bar.position.set(-2.3, 0.27, -0.62 + i * 0.41);
      group.add(bar);
    }
    const spine = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.06, 1.38), anim.antennaGlowMat);
    spine.position.set(-2.52, 0.27, 0);
    group.add(spine);

    anim.rfRings = [];
    for (let i = 0; i < 2; i++) {
      const rfRing = new THREE.Mesh(
        new THREE.RingGeometry(0.32, 0.42, 20),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0, side: THREE.DoubleSide })
      );
      rfRing.rotation.x = -Math.PI / 2;
      rfRing.position.set(-2.32, 0.38, 0);
      group.add(rfRing);
      anim.rfRings.push(rfRing);
    }

    // CP2102 UART, AMS1117 Regulator, Micro-USB Port with Recessed Slot
    const uart = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.14, 0.54), SHARED_MAT.icBody);
    uart.position.set(1.15, 0.27, 0);
    const reg = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.16, 0.62), SHARED_MAT.icBody);
    reg.position.set(0.35, 0.28, 0.45);
    const usb = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.3, 0.86), SHARED_MAT.steel);
    usb.position.set(w / 2 - 0.15, 0.35, 0);
    const usbSlot = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.14, 0.58), SHARED_MAT.holeDark);
    usbSlot.position.set(w / 2 + 0.18, 0.35, 0);
    group.add(uart, reg, usb, usbSlot);

    // Clickable EN (Reset) & BOOT Tactile Switches
    const enBase = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.18, 0.34), SHARED_MAT.steel);
    enBase.position.set(2.05, 0.29, -0.64);
    const enCap = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.13, 0.16, 12), SHARED_MAT.darkChassis);
    enCap.position.set(2.05, 0.41, -0.64);
    enCap.userData = { kind: "part-interactive", action: "reset-board", partId: instance.id };
    anim.resetCap = enCap;
    anim.resetSpring = { value: 0, velocity: 0 };

    const bootBase = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.18, 0.34), SHARED_MAT.steel);
    bootBase.position.set(2.05, 0.29, 0.64);
    const bootCap = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.13, 0.16, 12), SHARED_MAT.darkChassis);
    bootCap.position.set(2.05, 0.41, 0.64);
    group.add(enBase, enCap, bootBase, bootCap);

    anim.boardPwrLedMat = new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xef4444, emissiveIntensity: 1.0 });
    const pwrLed = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.1, 0.13), anim.boardPwrLedMat);
    pwrLed.position.set(1.62, 0.26, 0.46);

    anim.boardUserLedMat = new THREE.MeshStandardMaterial({ color: 0x3b82f6, emissive: 0x3b82f6, emissiveIntensity: 0.06 });
    const gpio2Led = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.1, 0.13), anim.boardUserLedMat);
    gpio2Led.position.set(1.62, 0.26, -0.46);

    anim.boardTxLedMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, emissive: 0x38bdf8, emissiveIntensity: 0.06 });
    const txLed = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.09, 0.11), anim.boardTxLedMat);
    txLed.position.set(1.52, 0.26, 0);
    group.add(pwrLed, gpio2Led, txLed);
  } else if (instance.type === "breadboard-half") {
    const tex = getCachedCanvasTexture("breadboard-half-v2", 1024, 680, (ctx, cw, ch) => {
      ctx.fillStyle = "#f5f4ef";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#d6d4cc";
      ctx.lineWidth = 8;
      ctx.strokeRect(4, 4, cw - 8, ch - 8);
      ctx.fillStyle = "#2563eb";
      ctx.fillRect(46, 30, cw - 92, 9);
      ctx.fillRect(46, ch - 39, cw - 92, 9);
      ctx.fillStyle = "#dc2626";
      ctx.fillRect(46, 110, cw - 92, 9);
      ctx.fillRect(46, ch - 119, cw - 92, 9);
      ctx.font = "bold 28px monospace";
      ctx.fillStyle = "#dc2626";
      ctx.fillText("+", 16, 114);
      ctx.fillText("+", 16, ch - 102);
      ctx.fillStyle = "#2563eb";
      ctx.fillText("-", 18, 48);
      ctx.fillText("-", 18, ch - 22);
      ctx.fillStyle = "#d8d6ce";
      ctx.fillRect(0, ch / 2 - 18, cw, 36);
      ctx.fillStyle = "#475569";
      ctx.font = "bold 18px monospace";
      for (const n of [1, 5, 10, 15, 20, 25, 30]) {
        const px = 56 + ((n - 1) / 29) * (cw - 112);
        ctx.fillText(String(n), px - 8, 150);
        ctx.fillText(String(n), px - 8, ch - 134);
      }
      const rows = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
      rows.forEach((r, idx) => {
        const py = idx < 5 ? 182 + idx * 31 : 390 + (idx - 5) * 31;
        ctx.fillText(r, 18, py);
        ctx.fillText(r, cw - 30, py);
      });
    });

    const body = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.84, d),
      new THREE.MeshStandardMaterial({ color: 0xf6f5f0, map: tex ?? undefined, roughness: 0.62 })
    );
    body.position.y = 0.42;
    body.castShadow = true;
    body.receiveShadow = true;
    group.add(body);

    const trench = new THREE.Mesh(
      new THREE.BoxGeometry(w - 0.1, 0.05, 0.28),
      new THREE.MeshStandardMaterial({ color: 0xcbc9bf, roughness: 0.85 })
    );
    trench.position.set(0, 0.835, 0);
    group.add(trench);

    // Instanced recessed tie-points + subtle inner metallic spring clips (2 draw calls total!)
    const inst = new THREE.InstancedMesh(SHARED_GEO.bbHole, SHARED_MAT.bbHole, def.pins.length);
    const clips = new THREE.InstancedMesh(SHARED_GEO.bbClip, SHARED_MAT.bbClip, def.pins.length);
    const dummy = new THREE.Object3D();
    const pinIds: string[] = [];
    def.pins.forEach((p, idx) => {
      dummy.position.set(p.localPos[0], p.localPos[1], p.localPos[2]);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
      dummy.position.set(p.localPos[0], p.localPos[1] + 0.022, p.localPos[2]);
      dummy.updateMatrix();
      clips.setMatrixAt(idx, dummy.matrix);
      pinIds.push(p.id);
    });
    inst.instanceMatrix.needsUpdate = true;
    clips.instanceMatrix.needsUpdate = true;
    inst.userData = { kind: "breadboard-pins", partId: instance.id, pinIds };
    group.add(inst, clips);
    breadboardInstanced = inst;
    breadboardPinIds = pinIds;
  } else if (instance.type === "dc-supply") {
    // High-contrast gunmetal bench instrument with brushed aluminum bezel & clear terminal labels
    const topTex = getCachedCanvasTexture("psu-top-v2", 512, 384, (ctx, cw, ch) => {
      ctx.fillStyle = "#2b3240";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#4b566b";
      ctx.lineWidth = 6;
      ctx.strokeRect(8, 8, cw - 16, ch - 16);
      ctx.fillStyle = "#cbd5e1";
      ctx.font = "bold 20px Inter, sans-serif";
      ctx.fillText("BENCH DC SUPPLY", 26, 36);
      ctx.font = "bold 18px monospace";
      ctx.fillStyle = "#94a3b8";
      ctx.fillText("POWER", 82, ch - 26);
      ctx.fillText("CV   CC", 222, ch - 26);
      ctx.fillStyle = "#fda4af";
      ctx.font = "bold 28px monospace";
      ctx.fillText("+", cw - 66, 90);
      ctx.fillStyle = "#cbd5e1";
      ctx.fillText("-", cw - 66, ch - 60);
    });

    const body = new THREE.Mesh(
      new THREE.BoxGeometry(w, 1.5, d),
      new THREE.MeshStandardMaterial({ color: 0x262c38, metalness: 0.42, roughness: 0.44 })
    );
    body.position.y = 0.75;
    body.castShadow = true;
    body.receiveShadow = true;
    const facePlate = new THREE.Mesh(
      new THREE.BoxGeometry(w - 0.14, 0.08, d - 0.14),
      new THREE.MeshStandardMaterial({ color: 0x323a4a, map: topTex ?? undefined, metalness: 0.35, roughness: 0.4 })
    );
    facePlate.position.y = 1.52;
    group.add(body, facePlate);

    // Backlit LCD Screen with recessed dark bezel
    const lcdBezel = new THREE.Mesh(new THREE.BoxGeometry(2.58, 0.08, 1.44), SHARED_MAT.holeDark);
    lcdBezel.position.set(-0.68, 1.56, -0.35);
    group.add(lcdBezel);

    if (typeof document !== "undefined") {
      const c = document.createElement("canvas");
      c.width = 256;
      c.height = 128;
      anim.psuCanvas = c;
      anim.psuTex = new THREE.CanvasTexture(c);
      anim.psuTex.colorSpace = THREE.SRGBColorSpace;
      const screen = new THREE.Mesh(
        new THREE.PlaneGeometry(2.42, 1.28),
        new THREE.MeshBasicMaterial({ map: anim.psuTex })
      );
      screen.rotation.x = -Math.PI / 2;
      screen.position.set(-0.68, 1.605, -0.35);
      group.add(screen);
    }

    // Clickable Illuminated Power Rocker Switch
    const swHousing = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.14, 0.48), SHARED_MAT.holeDark);
    swHousing.position.set(-1.15, 1.58, 0.92);
    const swRocker = new THREE.Mesh(
      new THREE.BoxGeometry(0.58, 0.2, 0.34),
      new THREE.MeshStandardMaterial({ color: 0xe11d48, emissive: 0xf43f5e, emissiveIntensity: 0.55, roughness: 0.32 })
    );
    swRocker.position.set(-1.15, 1.68, 0.92);
    swRocker.userData = { kind: "part-interactive", action: "toggle-psu", partId: instance.id };
    group.add(swHousing, swRocker);
    anim.psuSwitch = swRocker;
    anim.psuSwitchSpring = { value: instance.params.enabled !== false ? 1 : 0, velocity: 0 };

    // CV (green) & CC (red) indicator LEDs
    anim.psuCvLedMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x22c55e, emissiveIntensity: 0.8 });
    const cvLed = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.08, 10), anim.psuCvLedMat);
    cvLed.position.set(-0.08, 1.58, 0.92);
    anim.psuCcLedMat = new THREE.MeshStandardMaterial({ color: 0xe5484d, emissive: 0xe5484d, emissiveIntensity: 0.05 });
    const ccLed = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.08, 10), anim.psuCcLedMat);
    ccLed.position.set(0.32, 1.58, 0.92);
    group.add(cvLed, ccLed);

    // Sculpted 4mm Banana Binding Posts (Red + / Black -) with Brass Sockets
    const redPost = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.3, 0.38, 16), SHARED_MAT.redPlastic);
    redPost.position.set(1.55, 1.74, -0.55);
    const redBrass = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.4, 12), SHARED_MAT.brass);
    redBrass.position.set(1.55, 1.75, -0.55);
    const redBore = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.42, 10), SHARED_MAT.holeDark);
    redBore.position.set(1.55, 1.76, -0.55);

    const blkPost = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.3, 0.38, 16), SHARED_MAT.headerBlack);
    blkPost.position.set(1.55, 1.74, 0.55);
    const blkBrass = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.4, 12), SHARED_MAT.silver);
    blkBrass.position.set(1.55, 1.75, 0.55);
    const blkBore = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.42, 10), SHARED_MAT.holeDark);
    blkBore.position.set(1.55, 1.76, 0.55);
    group.add(redPost, redBrass, redBore, blkPost, blkBrass, blkBore);
  } else if (instance.type === "resistor") {
    const profile = [
      new THREE.Vector2(0.04, -0.54),
      new THREE.Vector2(0.23, -0.49),
      new THREE.Vector2(0.25, -0.35),
      new THREE.Vector2(0.2, -0.22),
      new THREE.Vector2(0.2, 0.22),
      new THREE.Vector2(0.25, 0.35),
      new THREE.Vector2(0.23, 0.49),
      new THREE.Vector2(0.04, 0.54),
    ];
    anim.resistorBodyMat = new THREE.MeshStandardMaterial({
      color: 0xe7d2ad,
      emissive: 0xef4444,
      emissiveIntensity: 0,
      roughness: 0.38,
    });
    const body = new THREE.Mesh(new THREE.LatheGeometry(profile, 16), anim.resistorBodyMat);
    body.rotation.z = Math.PI / 2;
    body.position.y = 0.4;
    body.castShadow = true;
    group.add(body);

    const bands = resistorColorBands(Number(instance.params.ohms ?? 220));
    const bandSpec: Array<[number, number]> = [
      [-0.36, 0.246],
      [-0.14, 0.208],
      [0.08, 0.208],
      [0.36, 0.246],
    ];
    bands.forEach((hex, idx) => {
      const [bx, br] = bandSpec[idx]!;
      const ring = new THREE.Mesh(
        new THREE.CylinderGeometry(br, br, 0.09, 16),
        new THREE.MeshStandardMaterial({ color: hex, roughness: 0.3 })
      );
      ring.rotation.z = Math.PI / 2;
      ring.position.set(bx, 0.4, 0);
      group.add(ring);
    });

    const horizLead = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 1.72, 8), SHARED_MAT.steel);
    horizLead.rotation.z = Math.PI / 2;
    horizLead.position.y = 0.4;
    const legL = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.26, 8), SHARED_MAT.steel);
    legL.position.set(-0.85, 0.28, 0);
    const legR = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.26, 8), SHARED_MAT.steel);
    legR.position.set(0.85, 0.28, 0);
    group.add(horizLead, legL, legR);
  } else if (instance.type === "led") {
    const colorMap: Record<string, number> = {
      red: 0xef4444,
      green: 0x22c55e,
      blue: 0x3b82f6,
      yellow: 0xeab308,
      white: 0xf8fafc,
    };
    const hex = colorMap[String(instance.params.color ?? "red")] ?? 0xef4444;
    anim.ledBaseColor = hex;
    anim.ledBrightnessSpring = { value: 0, velocity: 0 };

    // Polarity-marked holder base
    const holder = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.38, 0.15, 16), SHARED_MAT.darkChassis);
    holder.position.y = 0.09;
    const anvil = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.36, 0.06), SHARED_MAT.steel);
    anvil.position.set(0.08, 0.38, 0);
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.32, 0.05), SHARED_MAT.steel);
    post.position.set(-0.09, 0.36, 0);
    group.add(holder, anvil, post);

    anim.ledDomeMat = new THREE.MeshStandardMaterial({
      color: hex,
      emissive: hex,
      emissiveIntensity: 0.1,
      transparent: true,
      opacity: 0.8,
      roughness: 0.12,
      metalness: 0.05,
    });
    const flange = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.09, 16), anim.ledDomeMat);
    flange.position.y = 0.22;
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.27, 0.45, 16), anim.ledDomeMat);
    cyl.position.y = 0.47;
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.27, 16, 12, 0, Math.PI * 2, 0, Math.PI / 2), anim.ledDomeMat);
    dome.position.y = 0.69;
    group.add(flange, cyl, dome);

    anim.ledHaloMat = new THREE.MeshBasicMaterial({
      color: hex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const halo = new THREE.Mesh(new THREE.SphereGeometry(0.6, 12, 10), anim.ledHaloMat);
    halo.position.y = 0.64;
    group.add(halo);
    anim.ledHaloMesh = halo;

    const glowTex = getRadialGlowTexture();
    anim.ledFloorGlowMat = new THREE.MeshBasicMaterial({
      color: hex,
      map: glowTex ?? undefined,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const floorGlow = new THREE.Mesh(SHARED_GEO.ledFloorGlow, anim.ledFloorGlowMat);
    floorGlow.rotation.x = -Math.PI / 2;
    floorGlow.position.y = 0.032;
    group.add(floorGlow);
  } else if (instance.type === "servo-sg90") {
    // Translucent Sapphire-Blue SG90 with Visible Internal Motor Can + White Gear Train
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(2.32, 2.24, 1.24),
      new THREE.MeshStandardMaterial({ color: 0x2563eb, transparent: true, opacity: 0.8, roughness: 0.24 })
    );
    body.position.y = 1.12;
    body.castShadow = true;
    group.add(body);

    // Visible internal silver motor can + stacked white spur gears
    const motorCan = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 1.1, 12), SHARED_MAT.silver);
    motorCan.position.set(0.45, 0.8, 0);
    const g1 = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.24, 14), SHARED_MAT.whiteGear);
    g1.position.set(-0.55, 1.94, 0);
    const g2 = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.24, 12), SHARED_MAT.whiteGear);
    g2.position.set(0.05, 1.9, 0.14);
    const g3 = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.24, 12), SHARED_MAT.whiteGear);
    g3.position.set(0.5, 1.86, -0.1);
    group.add(motorCan, g1, g2, g3);

    const ear = new THREE.Mesh(
      new THREE.BoxGeometry(3.22, 0.22, 1.24),
      new THREE.MeshStandardMaterial({ color: 0x1d4ed8, roughness: 0.34 })
    );
    ear.position.y = 1.66;
    // Mounting ear screw holes
    for (const sx of [-1.38, 1.38]) {
      const sh = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.26, 10), SHARED_MAT.holeDark);
      sh.position.set(sx, 1.66, 0);
      group.add(sh);
    }

    const boss = new THREE.Mesh(
      new THREE.CylinderGeometry(0.56, 0.56, 0.42, 18),
      new THREE.MeshStandardMaterial({ color: 0x3b82f6, transparent: true, opacity: 0.86, roughness: 0.26 })
    );
    boss.position.set(-0.55, 2.38, 0);
    const subBoss = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.24, 0.32, 12),
      new THREE.MeshStandardMaterial({ color: 0x3b82f6, roughness: 0.28 })
    );
    subBoss.position.set(0.05, 2.32, 0);
    group.add(ear, boss, subBoss);

    // 3-wire Brown/Red/Orange Ribbon Pigtail + 3-Pin Connector Header
    const wireColors = [0x92400e, 0xe11d48, 0xf97316];
    wireColors.forEach((col, i) => {
      const seg = new THREE.Mesh(
        new THREE.BoxGeometry(0.36, 0.09, 0.1),
        new THREE.MeshStandardMaterial({ color: col, roughness: 0.48 })
      );
      seg.position.set(1.24, 0.24, -PITCH + i * PITCH);
      group.add(seg);
    });
    const hdr = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.28, 0.84), SHARED_MAT.headerBlack);
    hdr.position.set(1.38, 0.22, 0);
    group.add(hdr);

    // Detailed White Servo Arm with Linkage Holes + Brass Center Screw
    const hornGroup = new THREE.Group();
    hornGroup.position.set(-0.55, 2.66, 0);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.29, 0.29, 0.18, 16), SHARED_MAT.hornWhite);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.14, 0.28), SHARED_MAT.hornWhite);
    arm.position.x = 0.7;
    const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.14, 12), SHARED_MAT.hornWhite);
    tip.position.x = 1.46;
    const screw = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.22, 12), SHARED_MAT.brass);
    hornGroup.add(hub, arm, tip, screw);
    group.add(hornGroup);
    anim.servoHorn = hornGroup;
    anim.servoPhysics = { angle: Number(instance.params.angle ?? 90), velocity: 0 };
  } else if (instance.type === "servo-mg996r") {
    const body = new THREE.Mesh(new THREE.BoxGeometry(4.0, 3.3, 1.96), SHARED_MAT.darkChassis);
    body.position.y = 1.65;
    body.castShadow = true;
    const labelTex = getCachedCanvasTexture("mg996r-side", 256, 128, (ctx, cw, ch) => {
      ctx.fillStyle = "#1d222c";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#d97706";
      ctx.lineWidth = 4;
      ctx.strokeRect(10, 10, cw - 20, ch - 20);
      ctx.fillStyle = "#f8fafc";
      ctx.font = "bold 36px monospace";
      ctx.fillText("MG996R", 44, 62);
      ctx.fillStyle = "#f59e0b";
      ctx.font = "bold 20px monospace";
      ctx.fillText("METAL GEAR", 54, 98);
    });
    const sticker = new THREE.Mesh(
      new THREE.PlaneGeometry(3.4, 1.6),
      new THREE.MeshStandardMaterial({ ...(labelTex ? { map: labelTex } : {}), roughness: 0.45 })
    );
    sticker.position.set(0, 1.65, 0.99);
    const ear = new THREE.Mesh(new THREE.BoxGeometry(5.1, 0.26, 1.96), SHARED_MAT.gunmetal);
    ear.position.y = 2.45;
    for (const sx of [-2.25, 2.25]) {
      for (const sz of [-0.5, 0.5]) {
        const sh = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.3, 10), SHARED_MAT.holeDark);
        sh.position.set(sx, 2.45, sz);
        group.add(sh);
      }
    }
    const metalCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.68, 0.72, 0.45, 20), SHARED_MAT.silver);
    metalCollar.position.set(-0.92, 3.48, 0);
    const wireColors = [0x92400e, 0xe11d48, 0xf97316];
    wireColors.forEach((col, i) => {
      const seg = new THREE.Mesh(
        new THREE.BoxGeometry(0.45, 0.1, 0.12),
        new THREE.MeshStandardMaterial({ color: col, roughness: 0.48 })
      );
      seg.position.set(2.05, 0.24, -PITCH + i * PITCH);
      group.add(seg);
    });
    const hdr = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.3, 0.88), SHARED_MAT.headerBlack);
    hdr.position.set(2.25, 0.24, 0);
    group.add(body, sticker, ear, metalCollar, hdr);

    const hornGroup = new THREE.Group();
    hornGroup.position.set(-0.92, 3.78, 0);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.22, 18), SHARED_MAT.steel);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.16, 0.42), SHARED_MAT.steel);
    const screw = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.26, 12), SHARED_MAT.brass);
    hornGroup.add(hub, arm, screw);
    group.add(hornGroup);
    anim.servoHorn = hornGroup;
    anim.servoPhysics = { angle: Number(instance.params.angle ?? 90), velocity: 0 };
  } else if (instance.type === "dc-motor-wheel") {
    const yellowPlastic = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.38 });
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x181b22, roughness: 0.88 });
    // Yellow TT gearbox body
    const gearbox = new THREE.Mesh(new THREE.BoxGeometry(3.5, 1.55, 1.3), yellowPlastic);
    gearbox.position.set(0.35, 1.35, -0.35);
    gearbox.castShadow = true;
    // Brushed rear cylindrical DC motor can
    const can = new THREE.Mesh(new THREE.CylinderGeometry(0.66, 0.66, 1.7, 18), SHARED_MAT.silver);
    can.rotation.z = Math.PI / 2;
    can.position.set(-1.65, 1.35, -0.35);
    can.castShadow = true;
    const endCap = new THREE.Mesh(new THREE.CylinderGeometry(0.64, 0.64, 0.22, 18), SHARED_MAT.darkChassis);
    endCap.rotation.z = Math.PI / 2;
    endCap.position.set(-2.5, 1.35, -0.35);
    // Support stand under gearbox so motor sits cleanly on ESD mat
    const stand = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.58, 1.26), SHARED_MAT.gunmetal);
    stand.position.set(0.2, 0.29, -0.35);
    // Terminal block at M+ / M- pins
    const term = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.36, 0.78), SHARED_MAT.headerBlack);
    term.position.set(-2.15, 0.2, 0);
    // White double-D axle shaft
    const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 1.85, 12), SHARED_MAT.whiteGear);
    axle.rotation.x = Math.PI / 2;
    axle.position.set(1.15, 1.56, 0.45);
    group.add(gearbox, can, endCap, stand, term, axle);

    // Spinning spoked wheel + black treaded rubber tire
    const wheelGroup = new THREE.Group();
    wheelGroup.position.set(1.15, 1.56, 1.15);
    const tire = new THREE.Mesh(new THREE.CylinderGeometry(1.52, 1.52, 0.72, 24), tireMat);
    tire.rotation.x = Math.PI / 2;
    tire.castShadow = true;
    const rim = new THREE.Mesh(new THREE.CylinderGeometry(1.12, 1.12, 0.76, 20), yellowPlastic);
    rim.rotation.x = Math.PI / 2;
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.84, 14), SHARED_MAT.darkChassis);
    hub.rotation.x = Math.PI / 2;
    wheelGroup.add(tire, rim, hub);
    for (let i = 0; i < 5; i++) {
      const spoke = new THREE.Mesh(
        new THREE.BoxGeometry(0.22, 2.05, 0.8),
        i === 0 ? SHARED_MAT.hornWhite : SHARED_MAT.darkChassis
      );
      spoke.rotation.z = (i * Math.PI) / 5;
      wheelGroup.add(spoke);
    }
    group.add(wheelGroup);
    anim.motorWheel = wheelGroup;
  } else if (instance.type === "l298n-driver") {
    const pcbTex = getCachedCanvasTexture("l298n-pcb", 256, 256, (ctx, cw, ch) => {
      ctx.fillStyle = "#b91c1c";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#f8fafc";
      ctx.lineWidth = 3;
      ctx.strokeRect(8, 8, cw - 16, ch - 16);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 24px monospace";
      ctx.fillText("L298N", 88, 42);
      ctx.font = "bold 13px monospace";
      ctx.fillText("OUT1/2", 12, 124);
      ctx.fillText("OUT3/4", 190, 124);
      ctx.fillText("12V GND 5V", 14, 242);
      ctx.fillText("ENA IN1-4 ENB", 122, 242);
    });
    const pcb = new THREE.Mesh(
      new THREE.BoxGeometry(4.3, 0.22, 4.3),
      new THREE.MeshStandardMaterial({
        ...(pcbTex ? { map: pcbTex } : {}),
        color: pcbSurfaceColor(Boolean(pcbTex), 0xdc2626),
        roughness: 0.45,
      })
    );
    pcb.position.y = 0.14;
    pcb.castShadow = true;
    pcb.receiveShadow = true;
    group.add(pcb);

    // Tall black anodized finned heatsink + Multiwatt-15 L298N IC
    const sinkBase = new THREE.Mesh(new THREE.BoxGeometry(2.1, 2.2, 0.35), SHARED_MAT.darkChassis);
    sinkBase.position.set(0, 1.32, -1.05);
    sinkBase.castShadow = true;
    group.add(sinkBase);
    for (let i = -2; i <= 2; i++) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.16, 2.2, 0.85), SHARED_MAT.gunmetal);
      fin.position.set(i * 0.44, 1.32, -1.35);
      fin.castShadow = true;
      group.add(fin);
    }
    const ic = new THREE.Mesh(new THREE.BoxGeometry(1.75, 1.35, 0.42), SHARED_MAT.icBody);
    ic.position.set(0, 0.96, -0.68);
    group.add(ic);

    // Dual electrolytic filter capacitors
    for (const cx of [-0.72, 0.72]) {
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.82, 14), SHARED_MAT.darkChassis);
      cap.position.set(cx, 0.65, 0.42);
      const capTop = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.04, 14), SHARED_MAT.silver);
      capTop.position.set(cx, 1.07, 0.42);
      group.add(cap, capTop);
    }

    // Blue screw terminal blocks (OUT1/2 left, OUT3/4 right, 12V/GND/5V front-left)
    const blueTermMat = new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.4 });
    const termLeft = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.62, 1.08), blueTermMat);
    termLeft.position.set(-1.82, 0.48, -0.05);
    const termRight = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.62, 1.08), blueTermMat);
    termRight.position.set(1.82, 0.48, -0.05);
    const termPower = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.62, 0.56), blueTermMat);
    termPower.position.set(-1.05, 0.48, 1.82);
    const logicHdr = new THREE.Mesh(new THREE.BoxGeometry(1.68, 0.28, 0.32), SHARED_MAT.headerBlack);
    logicHdr.position.set(0.68, 0.32, 1.88);
    group.add(termLeft, termRight, termPower, logicHdr);

    // Removable yellow jumper caps for ENA / ENB
    const jumperMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.38 });
    const enaCap = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.32, 0.22), jumperMat);
    enaCap.position.set(0.05, 0.48, 1.66);
    const enbCap = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.32, 0.22), jumperMat);
    enbCap.position.set(0.05 + PITCH * 5, 0.48, 1.66);
    enaCap.visible = instance.params.enaJumper !== false;
    enbCap.visible = instance.params.enbJumper !== false;
    group.add(enaCap, enbCap);
    anim.l298nEnaCap = enaCap;
    anim.l298nEnbCap = enbCap;

    // Red power LED
    const pwrLedMat = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0xef4444,
      emissiveIntensity: 0.05,
      roughness: 0.3,
    });
    const pwrLed = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.14, 0.16), pwrLedMat);
    pwrLed.position.set(-1.42, 0.32, 1.15);
    group.add(pwrLed);
    anim.l298nPowerLedMat = pwrLedMat;
  } else if (instance.type === "pca9685-driver") {
    const pcbTex = getCachedCanvasTexture("pca9685-pcb", 512, 256, (ctx, cw, ch) => {
      ctx.fillStyle = "#1d4ed8";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#e2e8f0";
      ctx.lineWidth = 4;
      ctx.strokeRect(10, 10, cw - 20, ch - 20);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 28px monospace";
      ctx.fillText("PCA9685 PWM", 150, 56);
      ctx.font = "bold 18px monospace";
      ctx.fillText("V+  GND", 206, 98);
      ctx.fillText("CH0  CH1  CH2  CH3  CH4  CH5", 76, 224);
    });
    const pcb = new THREE.Mesh(
      new THREE.BoxGeometry(6.2, 0.2, 2.5),
      new THREE.MeshStandardMaterial({
        ...(pcbTex ? { map: pcbTex } : {}),
        color: pcbSurfaceColor(Boolean(pcbTex), 0x2563eb),
        roughness: 0.42,
      })
    );
    pcb.position.y = 0.14;
    pcb.castShadow = true;
    pcb.receiveShadow = true;

    const ic = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.18, 0.95), SHARED_MAT.icBody);
    ic.position.set(0.35, 0.3, -0.05);
    const vTerm = new THREE.Mesh(
      new THREE.BoxGeometry(1.05, 0.56, 0.54),
      new THREE.MeshStandardMaterial({ color: 0x16a34a, roughness: 0.42 })
    );
    vTerm.position.set(-0.05, 0.46, -0.92);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.72, 16), SHARED_MAT.silver);
    cap.position.set(-1.35, 0.58, -0.42);
    const i2cHdr = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.24, 1.15), SHARED_MAT.headerBlack);
    i2cHdr.position.set(-2.75, 0.28, -0.07);
    const chHdr = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.24, 0.34), SHARED_MAT.headerBlack);
    chHdr.position.set(0, 0.28, 0.95);
    const pwrLedMat = new THREE.MeshStandardMaterial({
      color: 0x22c55e,
      emissive: 0x22c55e,
      emissiveIntensity: 0.05,
      roughness: 0.3,
    });
    const pwrLed = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.12, 0.16), pwrLedMat);
    pwrLed.position.set(1.85, 0.3, -0.68);
    group.add(pcb, ic, vTerm, cap, i2cHdr, chHdr, pwrLed);
    anim.pcaPowerLedMat = pwrLedMat;
  } else if (instance.type === "robot-arm-4dof") {
    // Weighted turntable base + front 6-pin labeled header skirt
    const baseSkirt = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.36, 1.1), SHARED_MAT.darkChassis);
    baseSkirt.position.set(0, 0.18, 1.98);
    const basePlate = new THREE.Mesh(new THREE.CylinderGeometry(2.15, 2.28, 0.46, 24), SHARED_MAT.darkChassis);
    basePlate.position.y = 0.23;
    basePlate.castShadow = true;
    basePlate.receiveShadow = true;
    const hdr = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.26, 0.32), SHARED_MAT.headerBlack);
    hdr.position.set(0, 0.36, 2.35);
    const pwrLedMat = new THREE.MeshStandardMaterial({
      color: 0x22c55e,
      emissive: 0x22c55e,
      emissiveIntensity: 0.05,
      roughness: 0.3,
    });
    const pwrLed = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.14, 0.16), pwrLedMat);
    pwrLed.position.set(-1.12, 0.42, 1.85);
    group.add(baseSkirt, basePlate, hdr, pwrLed);
    anim.armPowerLedMat = pwrLedMat;

    const accentMat = new THREE.MeshStandardMaterial({ color: 0x5e6ad2, roughness: 0.36, metalness: 0.25 });
    const linkMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.42, metalness: 0.35 });

    // Base yaw pivot
    const basePivot = new THREE.Group();
    basePivot.position.set(0, 0.48, 0);
    const turret = new THREE.Mesh(new THREE.CylinderGeometry(1.42, 1.56, 0.65, 20), SHARED_MAT.gunmetal);
    turret.position.y = 0.32;
    turret.castShadow = true;
    const shoulderMount = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.9, 1.15), SHARED_MAT.darkChassis);
    shoulderMount.position.y = 0.95;
    basePivot.add(turret, shoulderMount);

    // Shoulder pitch pivot
    const shoulderPivot = new THREE.Group();
    shoulderPivot.position.set(0, 1.25, 0);
    const shoulderDrum = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 1.38, 16), accentMat);
    shoulderDrum.rotation.x = Math.PI / 2;
    const lowerBeamL = new THREE.Mesh(new THREE.BoxGeometry(0.58, 3.1, 0.18), linkMat);
    lowerBeamL.position.set(0, 1.55, -0.45);
    lowerBeamL.castShadow = true;
    const lowerBeamR = new THREE.Mesh(new THREE.BoxGeometry(0.58, 3.1, 0.18), linkMat);
    lowerBeamR.position.set(0, 1.55, 0.45);
    lowerBeamR.castShadow = true;
    shoulderPivot.add(shoulderDrum, lowerBeamL, lowerBeamR);
    basePivot.add(shoulderPivot);

    // Elbow pitch pivot
    const elbowPivot = new THREE.Group();
    elbowPivot.position.set(0, 3.05, 0);
    const elbowDrum = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 1.15, 16), accentMat);
    elbowDrum.rotation.x = Math.PI / 2;
    const upperBeam = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.46, 0.48), linkMat);
    upperBeam.position.set(1.3, 0, 0);
    upperBeam.castShadow = true;
    const wrist = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.56, 0.86), SHARED_MAT.darkChassis);
    wrist.position.set(2.65, 0, 0);
    elbowPivot.add(elbowDrum, upperBeam, wrist);
    shoulderPivot.add(elbowPivot);

    // Dual-jaw gripper
    const jawL = new THREE.Group();
    jawL.position.set(2.85, 0, -0.28);
    const jawLMesh = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.24, 0.14), SHARED_MAT.silver);
    jawLMesh.position.set(0.52, 0, 0);
    jawL.add(jawLMesh);

    const jawR = new THREE.Group();
    jawR.position.set(2.85, 0, 0.28);
    const jawRMesh = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.24, 0.14), SHARED_MAT.silver);
    jawRMesh.position.set(0.52, 0, 0);
    jawR.add(jawRMesh);

    elbowPivot.add(jawL, jawR);
    group.add(basePivot);

    const initBase = Number(instance.params.base ?? 90);
    const initShoulder = Number(instance.params.shoulder ?? 90);
    const initElbow = Number(instance.params.elbow ?? 90);
    const initGripper = Number(instance.params.gripper ?? 45);
    const initRad = computeArmJointRadians({
      base: initBase,
      shoulder: initShoulder,
      elbow: initElbow,
      gripper: initGripper,
    });
    basePivot.rotation.y = initRad.baseYaw;
    shoulderPivot.rotation.z = initRad.shoulderPitch;
    elbowPivot.rotation.z = initRad.elbowPitch;
    jawL.rotation.y = initRad.jawAngle;
    jawR.rotation.y = -initRad.jawAngle;

    anim.armPivots = {
      base: basePivot,
      shoulder: shoulderPivot,
      elbow: elbowPivot,
      jawL,
      jawR,
      physics: {
        base: { angle: initBase, velocity: 0 },
        shoulder: { angle: initShoulder, velocity: 0 },
        elbow: { angle: initElbow, velocity: 0 },
        gripper: { angle: initGripper, velocity: 0 },
      },
    };
  } else if (instance.type === "buzzer") {
    const topTex = getCachedCanvasTexture("buzzer-top", 128, 128, (ctx, cw, ch) => {
      ctx.fillStyle = "#252a36";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#4b5568";
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(cw / 2, ch / 2, 56, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "#f8fafc";
      ctx.font = "bold 26px monospace";
      ctx.fillText("+", 18, 36);
    });
    const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.75, 0.88, 22), SHARED_MAT.darkChassis);
    housing.position.y = 0.46;
    housing.castShadow = true;
    const topCap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.7, 0.7, 0.04, 22),
      new THREE.MeshStandardMaterial({ color: 0x2c3240, map: topTex ?? undefined, roughness: 0.45 })
    );
    topCap.position.y = 0.9;
    const portRing = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.05, 16), SHARED_MAT.holeDark);
    portRing.position.y = 0.905;
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.21, 0.05, 14), SHARED_MAT.brass);
    disc.position.y = 0.915;
    group.add(housing, topCap, portRing, disc);
    anim.buzzerDisc = disc;

    anim.buzzerRings = [];
    for (let i = 0; i < 3; i++) {
      const waveRing = new THREE.Mesh(
        new THREE.RingGeometry(0.75, 0.88, 24),
        new THREE.MeshBasicMaterial({ color: 0x828fff, transparent: true, opacity: 0, side: THREE.DoubleSide })
      );
      waveRing.rotation.x = -Math.PI / 2;
      waveRing.position.y = 0.96 + i * 0.03;
      group.add(waveRing);
      anim.buzzerRings.push(waveRing);
    }
  } else if (instance.type === "oled-ssd1306") {
    const pcbTex = getCachedCanvasTexture("oled-pcb-v2", 256, 256, (ctx, cw, ch) => {
      ctx.fillStyle = "#1a468c";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#60a5fa";
      ctx.lineWidth = 4;
      ctx.strokeRect(6, 6, cw - 12, ch - 12);
      ctx.font = "bold 15px monospace";
      ctx.textAlign = "center";
      ctx.fillStyle = "#cbd5e1";
      ctx.fillText("GND", 92, 46);
      ctx.fillStyle = "#fda4af";
      ctx.fillText("VCC", 118, 46);
      ctx.fillStyle = "#7dd3fc";
      ctx.fillText("SCL", 143, 46);
      ctx.fillText("SDA", 168, 46);
    });
    const pcb = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.16, d),
      new THREE.MeshStandardMaterial({ color: 0x1e4e9c, map: pcbTex ?? undefined, roughness: 0.4 })
    );
    pcb.position.y = 0.12;
    pcb.castShadow = true;
    group.add(pcb);

    addMountingHoles(group, [[-1.12, -1.14], [1.12, -1.14], [-1.12, 1.14], [1.12, 1.14]], 0.12);

    const flex = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.05, 0.34), SHARED_MAT.copperFlex);
    flex.position.set(0, 0.22, 1.16);
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(2.58, 0.14, 1.78), SHARED_MAT.holeDark);
    bezel.position.set(0, 0.25, 0.22);
    group.add(flex, bezel);

    if (typeof document !== "undefined") {
      const c = document.createElement("canvas");
      c.width = 128;
      c.height = 64;
      const ctx = c.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#040812";
        ctx.fillRect(0, 0, 128, 64);
      }
      anim.oledCanvas = c;
      anim.oledTex = new THREE.CanvasTexture(c);
      anim.oledTex.magFilter = THREE.NearestFilter;
      anim.oledTex.minFilter = THREE.NearestFilter;
      const glass = new THREE.Mesh(
        new THREE.PlaneGeometry(2.38, 1.2),
        new THREE.MeshBasicMaterial({ map: anim.oledTex })
      );
      glass.rotation.x = -Math.PI / 2;
      glass.position.set(0, 0.33, 0.22);
      group.add(glass);
    }
  } else if (instance.type === "push-button") {
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.4, 1.12), SHARED_MAT.darkChassis);
    base.position.y = 0.22;
    base.castShadow = true;
    const plate = new THREE.Mesh(new THREE.BoxGeometry(1.14, 0.07, 1.14), SHARED_MAT.steel);
    plate.position.y = 0.45;
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.35, 0.32, 16), SHARED_MAT.headerBlack);
    cap.position.y = 0.62;
    cap.userData = { kind: "part-interactive", action: "press-button", partId: instance.id };
    group.add(base, plate, cap);
    anim.buttonCap = cap;
    anim.buttonSpring = { value: 0, velocity: 0 };
  } else if (instance.type === "potentiometer") {
    const dialTex = getCachedCanvasTexture("pot-dial-v2", 256, 256, (ctx, cw, ch) => {
      ctx.fillStyle = "#1d3a8a";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#93c5fd";
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(cw / 2, ch / 2, 100, Math.PI * 0.75, Math.PI * 2.25);
      ctx.stroke();
      ctx.fillStyle = "#f8fafc";
      ctx.font = "bold 22px monospace";
      ctx.fillText("0", 38, 218);
      ctx.fillText("100", 180, 218);
    });
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.88, 0.88, 0.56, 22),
      new THREE.MeshStandardMaterial({ color: 0x2246a6, map: dialTex ?? undefined, roughness: 0.42 })
    );
    body.position.y = 0.3;
    body.castShadow = true;
    const hexNut = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.56, 0.16, 6), SHARED_MAT.steel);
    hexNut.position.y = 0.64;
    group.add(body, hexNut);

    const knobGroup = new THREE.Group();
    knobGroup.position.set(0, 0.72, 0);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.52, 0.74, 18), SHARED_MAT.gunmetal);
    shaft.position.y = 0.37;
    shaft.userData = { kind: "part-interactive", action: "drag-pot", partId: instance.id };
    const topCap = new THREE.Mesh(new THREE.CylinderGeometry(0.41, 0.41, 0.05, 18), SHARED_MAT.steel);
    topCap.position.y = 0.75;
    const pointer = new THREE.Mesh(
      new THREE.BoxGeometry(0.09, 0.06, 0.38),
      new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x828fff, emissiveIntensity: 0.6 })
    );
    pointer.position.set(0, 0.78, -0.15);
    knobGroup.add(shaft, topCap, pointer);
    group.add(knobGroup);
    anim.potKnob = knobGroup;
    anim.potSpring = { value: Number(instance.params.position ?? 0.5), velocity: 0 };
  } else if (instance.type === "hc-sr04") {
    const tex = getCachedCanvasTexture("hc-sr04-v2", 512, 256, (ctx, cw, ch) => {
      ctx.fillStyle = "#1f54c4";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#93c5fd";
      ctx.lineWidth = 4;
      ctx.strokeRect(8, 8, cw - 16, ch - 16);
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 28px monospace";
      ctx.fillText("HC-SR04", 196, 48);
      ctx.font = "bold 24px monospace";
      ctx.fillText("T", 42, 224);
      ctx.fillText("R", 448, 224);
      ctx.font = "bold 16px monospace";
      ctx.textAlign = "center";
      ctx.fillStyle = "#fda4af";
      ctx.fillText("VCC", 210, 220);
      ctx.fillStyle = "#f8fafc";
      ctx.fillText("TRG", 242, 220);
      ctx.fillStyle = "#fde047";
      ctx.fillText("ECH", 274, 220);
      ctx.fillStyle = "#cbd5e1";
      ctx.fillText("GND", 306, 220);
    });
    const pcb = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.16, d),
      new THREE.MeshStandardMaterial({ color: 0x2258cc, map: tex ?? undefined, roughness: 0.42 })
    );
    pcb.position.y = 0.12;
    pcb.castShadow = true;
    const xtal = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.25, 0.25), SHARED_MAT.steel);
    xtal.position.set(0, 0.32, -0.45);
    group.add(pcb, xtal);

    for (const sx of [-1.22, 1.22]) {
      const can = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.75, 1.16, 22), SHARED_MAT.steel);
      can.position.set(sx, 0.76, -0.1);
      can.castShadow = true;
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.67, 0.075, 8, 22), SHARED_MAT.steel);
      rim.rotation.x = Math.PI / 2;
      rim.position.set(sx, 1.35, -0.1);
      const grille = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.04, 18), SHARED_MAT.meshDark);
      grille.position.set(sx, 1.33, -0.1);
      const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.28, 0.06, 12), SHARED_MAT.silver);
      cone.position.set(sx, 1.34, -0.1);
      group.add(can, rim, grille, cone);
    }

    anim.sonarRings = [];
    for (let i = 0; i < 3; i++) {
      const wave = new THREE.Mesh(
        new THREE.RingGeometry(0.28, 0.36, 18),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0, side: THREE.DoubleSide })
      );
      wave.position.set(-1.22, 0.95, -1.0);
      group.add(wave);
      anim.sonarRings.push(wave);
    }

    const targetGroup = new THREE.Group();
    const initDist = Number(instance.params.distanceCm ?? 35);
    targetGroup.position.set(0, 0, sonarDistanceToLocalZ(initDist));
    const stand = new THREE.Mesh(new THREE.BoxGeometry(1.72, 0.1, 0.45), SHARED_MAT.gunmetal);
    stand.position.y = 0.05;
    const paddle = new THREE.Mesh(
      new THREE.BoxGeometry(1.82, 1.48, 0.08),
      new THREE.MeshStandardMaterial({ color: 0x6366f1, transparent: true, opacity: 0.36, roughness: 0.2, side: THREE.DoubleSide })
    );
    paddle.position.y = 0.84;
    paddle.userData = { kind: "part-interactive", action: "drag-sonar-target", partId: instance.id };
    targetGroup.add(stand, paddle);

    if (typeof document !== "undefined") {
      const c = document.createElement("canvas");
      c.width = 160;
      c.height = 54;
      anim.sonarTargetCanvas = c;
      anim.sonarTargetTex = new THREE.CanvasTexture(c);
      anim.sonarTargetTex.colorSpace = THREE.SRGBColorSpace;
      const badge = new THREE.Mesh(
        new THREE.PlaneGeometry(1.5, 0.5),
        new THREE.MeshBasicMaterial({ map: anim.sonarTargetTex, transparent: true, side: THREE.DoubleSide })
      );
      badge.position.set(0, 1.24, 0.06);
      badge.userData = { kind: "part-interactive", action: "drag-sonar-target", partId: instance.id };
      targetGroup.add(badge);
    }

    group.add(targetGroup);
    anim.sonarTarget = targetGroup;
  } else if (instance.type === "dht22") {
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, 0.84, 1.94), SHARED_MAT.whiteGear);
    body.position.set(0, 0.44, -0.15);
    body.castShadow = true;
    const tab = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.24, 0.48), SHARED_MAT.whiteGear);
    tab.position.set(0, 0.14, -1.33);
    const tabHole = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.28, 12), SHARED_MAT.holeDark);
    tabHole.position.set(0, 0.14, -1.33);
    const cavity = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.06, 1.32), SHARED_MAT.meshDark);
    cavity.position.set(0, 0.855, -0.18);
    group.add(body, tab, tabHole, cavity);

    for (let r = 0; r < 4; r++) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.08, 0.12), SHARED_MAT.hornWhite);
      slat.position.set(0, 0.88, -0.66 + r * 0.34);
      slat.rotation.x = 0.22;
      group.add(slat);
    }

    anim.dhtStatusLedMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x38bdf8, emissiveIntensity: 0.65 });
    const led = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.05, 10), anim.dhtStatusLedMat);
    led.position.set(0.5, 0.88, 0.62);
    group.add(led);
  }

  // Add clearly visible, color-collared pins for all non-breadboard parts
  if (instance.type !== "breadboard-half") {
    for (const pin of def.pins) {
      const pm = createPinMarker(instance.id, pin.id, pin.localPos, pin.role, pin.capabilities);
      group.add(pm);
      pinMeshes.set(pin.id, pm);
    }
  }

  const selectionRing = makeRingMesh(w, d, 0x828fff, 0.028);
  const faultRing = makeRingMesh(w, d, 0xe5484d, 0.036);
  group.add(selectionRing, faultRing);

  group.position.set(instance.x, 0, instance.z);
  group.rotation.y = (instance.rotationY * Math.PI) / 180;

  return {
    partId: instance.id,
    partType: instance.type,
    group,
    pinMeshes,
    breadboardInstanced,
    breadboardPinIds,
    selectionRing,
    faultRing,
    anim,
    rotSpring: { value: instance.rotationY, velocity: 0 },
    dropSpring: { value: 0, velocity: 0 },
  };
}

export function updatePartVisual(
  handle: PartMeshHandle,
  instance: PartInstance,
  sim: SimulationSnapshot | null,
  electrical: ElectricalReport,
  timeSec = 0,
  dt = 1 / 60
): void {
  const { anim } = handle;
  const compState = electrical.componentStates[instance.id];
  const nowMs = typeof performance !== "undefined" ? performance.now() : 0;

  if (instance.type === "led" && anim.ledDomeMat) {
    if (compState?.burnedOut) {
      anim.ledDomeMat.color.setHex(0x1f1d1c);
      anim.ledDomeMat.emissive.setHex(0x451a03);
      anim.ledDomeMat.emissiveIntensity = 0.25;
      anim.ledDomeMat.opacity = 0.96;
      if (anim.ledHaloMat) anim.ledHaloMat.opacity = 0;
      if (anim.ledFloorGlowMat) anim.ledFloorGlowMat.opacity = 0;
    } else {
      const targetBright = compState?.brightness ?? 0;
      const smoothBright = anim.ledBrightnessSpring
        ? Math.max(0, stepSpring(anim.ledBrightnessSpring, targetBright, 320, 32, dt))
        : targetBright;
      anim.ledDomeMat.color.setHex(anim.ledBaseColor ?? 0xef4444);
      anim.ledDomeMat.emissive.setHex(anim.ledBaseColor ?? 0xef4444);
      anim.ledDomeMat.emissiveIntensity = 0.08 + smoothBright * 2.6;
      anim.ledDomeMat.opacity = 0.78 + smoothBright * 0.16;
      if (anim.ledHaloMat && anim.ledHaloMesh) {
        anim.ledHaloMat.opacity = smoothBright * 0.34;
        const s = 0.85 + smoothBright * 0.35;
        anim.ledHaloMesh.scale.set(s, s, s);
      }
      if (anim.ledFloorGlowMat) {
        anim.ledFloorGlowMat.opacity = smoothBright * 0.45;
      }
    }
  } else if (instance.type === "resistor" && anim.resistorBodyMat) {
    const mw = compState?.powerMw ?? 0;
    const heat = mw > 250 ? Math.min(1, (mw - 250) / 500) : 0;
    anim.resistorBodyMat.emissiveIntensity = heat * (0.8 + 0.2 * Math.sin(timeSec * 8));
  } else if ((instance.type === "servo-sg90" || instance.type === "servo-mg996r") && anim.servoHorn) {
    const targetAngle = sim?.servoAngles[instance.id] ?? Number(instance.params.angle ?? 90);
    const maxDegPerSec = instance.type === "servo-mg996r" ? 340 : 500;
    const angle = anim.servoPhysics
      ? stepServoPhysics(anim.servoPhysics, targetAngle, maxDegPerSec, dt)
      : targetAngle;
    anim.servoHorn.rotation.y = -((angle - 90) * Math.PI) / 180;
  } else if (instance.type === "dc-motor-wheel" && anim.motorWheel) {
    const rpm = sim?.motorSpeeds[instance.id] ?? 0;
    if (rpm !== 0) {
      anim.motorWheel.rotation.z -= rpm * ((Math.PI * 2) / 60) * dt;
    }
  } else if (instance.type === "l298n-driver") {
    if (anim.l298nPowerLedMat) {
      anim.l298nPowerLedMat.emissiveIntensity = compState?.powered ? 2.0 : 0.05;
    }
    if (anim.l298nEnaCap) anim.l298nEnaCap.visible = instance.params.enaJumper !== false;
    if (anim.l298nEnbCap) anim.l298nEnbCap.visible = instance.params.enbJumper !== false;
  } else if (instance.type === "pca9685-driver") {
    if (anim.pcaPowerLedMat) {
      anim.pcaPowerLedMat.emissiveIntensity = compState?.powered ? 1.8 : 0.05;
    }
  } else if (instance.type === "robot-arm-4dof" && anim.armPivots) {
    if (anim.armPowerLedMat) {
      anim.armPowerLedMat.emissiveIntensity = compState?.powered ? 1.8 : 0.05;
    }
    const target = sim?.armJoints[instance.id] ?? {
      base: Number(instance.params.base ?? 90),
      shoulder: Number(instance.params.shoulder ?? 90),
      elbow: Number(instance.params.elbow ?? 90),
      gripper: Number(instance.params.gripper ?? 45),
    };
    const p = anim.armPivots.physics;
    const rad = computeArmJointRadians({
      base: stepServoPhysics(p.base, target.base, 360, dt),
      shoulder: stepServoPhysics(p.shoulder, target.shoulder, 360, dt),
      elbow: stepServoPhysics(p.elbow, target.elbow, 360, dt),
      gripper: stepServoPhysics(p.gripper, target.gripper, 420, dt),
    });
    anim.armPivots.base.rotation.y = rad.baseYaw;
    anim.armPivots.shoulder.rotation.z = rad.shoulderPitch;
    anim.armPivots.elbow.rotation.z = rad.elbowPitch;
    anim.armPivots.jawL.rotation.y = rad.jawAngle;
    anim.armPivots.jawR.rotation.y = -rad.jawAngle;
  } else if (instance.type === "buzzer" && anim.buzzerRings) {
    const freq = sim?.buzzerFreqHz[instance.id] ?? 0;
    const speed = freq > 0 ? Math.max(2.2, Math.min(5.5, freq / 500)) : 0;
    anim.buzzerRings.forEach((ring, idx) => {
      const mat = ring.material as THREE.MeshBasicMaterial;
      if (freq > 0) {
        const phase = (timeSec * speed + idx / anim.buzzerRings!.length) % 1;
        const scale = 1 + phase * 1.65;
        ring.scale.set(scale, scale, 1);
        mat.opacity = (1 - phase) * 0.8;
      } else {
        ring.scale.set(1, 1, 1);
        mat.opacity = 0;
      }
    });
    if (anim.buzzerDisc) {
      anim.buzzerDisc.position.y = freq > 0 ? 0.915 + Math.sin(timeSec * 90) * 0.012 : 0.915;
    }
  } else if (instance.type === "oled-ssd1306" && anim.oledCanvas && anim.oledTex) {
    const buf = sim?.oledBuffers[instance.id] ?? null;
    const powered = compState?.powered ?? false;
    if (buf !== anim.lastOledBuf || powered !== anim.lastOledPowered) {
      anim.lastOledBuf = buf;
      anim.lastOledPowered = powered;
      const ctx = anim.oledCanvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = powered ? "#050b16" : "#030406";
        ctx.fillRect(0, 0, 128, 64);
        if (buf && powered) {
          for (let y = 0; y < 64; y++) {
            ctx.fillStyle = y < 16 ? "#fde047" : "#5eead4";
            for (let x = 0; x < 128; x++) {
              if (buf[y * 128 + x]) {
                ctx.fillRect(x, y, 1, 1);
              }
            }
          }
        }
        anim.oledTex.needsUpdate = true;
      }
    }
  } else if (instance.type === "push-button" && anim.buttonCap && anim.buttonSpring) {
    const pressed = Boolean(sim?.pressedButtons[instance.id]);
    const travel = stepSpring(anim.buttonSpring, pressed ? 1 : 0, 560, 28, dt);
    anim.buttonCap.position.y = 0.62 - travel * 0.13;
  } else if (instance.type === "potentiometer" && anim.potKnob && anim.potSpring) {
    const targetPos = sim?.potPositions[instance.id] ?? Number(instance.params.position ?? 0.5);
    const smoothPos = stepSpring(anim.potSpring, targetPos, 280, 26, dt);
    anim.potKnob.rotation.y = -((smoothPos - 0.5) * 270 * Math.PI) / 180;
  } else if (instance.type === "arduino-uno") {
    const bp = electrical.boardPower[instance.id];
    if (anim.boardPwrLedMat) anim.boardPwrLedMat.emissiveIntensity = bp?.powered ? 1.2 : 0.04;
    if (anim.boardUserLedMat) {
      const d13 = sim?.boardPinStates[instance.id]?.["D13"];
      anim.boardUserLedMat.emissiveIntensity =
        bp?.powered && d13 && d13.mode === "OUTPUT" && d13.pwmDuty > 0.1 ? 2.2 : 0.04;
    }
    if (anim.boardTxLedMat) {
      const lastTx = sim?.serialTxAtMs[instance.id] ?? 0;
      anim.boardTxLedMat.emissiveIntensity = bp?.powered && lastTx > 0 && nowMs - lastTx < 140 ? 2.2 : 0.04;
    }
    if (anim.resetCap && anim.resetSpring) {
      const pressed = Boolean(anim.resetPressUntil && nowMs < anim.resetPressUntil);
      const t = stepSpring(anim.resetSpring, pressed ? 1 : 0, 520, 28, dt);
      anim.resetCap.position.y = 0.44 - t * 0.08;
    }
  } else if (instance.type === "esp32-devkit") {
    const bp = electrical.boardPower[instance.id];
    if (anim.boardPwrLedMat) anim.boardPwrLedMat.emissiveIntensity = bp?.powered ? 1.15 : 0.04;
    if (anim.boardUserLedMat) {
      const g2 = sim?.boardPinStates[instance.id]?.["GPIO2"];
      anim.boardUserLedMat.emissiveIntensity =
        bp?.powered && g2 && g2.mode === "OUTPUT" && g2.pwmDuty > 0.1 ? 2.2 : 0.04;
    }
    if (anim.boardTxLedMat) {
      const lastTx = sim?.serialTxAtMs[instance.id] ?? 0;
      anim.boardTxLedMat.emissiveIntensity = bp?.powered && lastTx > 0 && nowMs - lastTx < 140 ? 2.2 : 0.04;
    }
    if (anim.resetCap && anim.resetSpring) {
      const pressed = Boolean(anim.resetPressUntil && nowMs < anim.resetPressUntil);
      const t = stepSpring(anim.resetSpring, pressed ? 1 : 0, 520, 28, dt);
      anim.resetCap.position.y = 0.41 - t * 0.06;
    }
    if (anim.antennaGlowMat) {
      const radio = sim?.radioActivity[instance.id];
      const pulse = 0.65 + 0.35 * Math.sin(timeSec * 6);
      const rfColor =
        radio?.wifiActive && radio?.btActive
          ? 0x818cf8
          : radio?.wifiActive
          ? 0x38bdf8
          : radio?.btActive
          ? 0x5e6ad2
          : 0x000000;
      const active = Boolean(bp?.powered && (radio?.wifiActive || radio?.btActive));
      anim.antennaGlowMat.emissiveIntensity = active ? 1.65 * pulse : 0;
      if (active) anim.antennaGlowMat.emissive.setHex(rfColor);
      if (anim.rfRings) {
        anim.rfRings.forEach((ring, idx) => {
          const mat = ring.material as THREE.MeshBasicMaterial;
          if (active) {
            const phase = (timeSec * 1.4 + idx * 0.5) % 1;
            const s = 1 + phase * 3.0;
            ring.scale.set(s, s, 1);
            mat.color.setHex(rfColor);
            mat.opacity = (1 - phase) * 0.65;
          } else {
            mat.opacity = 0;
          }
        });
      }
    }
  } else if (instance.type === "dc-supply") {
    const enabled = sim?.supplyEnabled[instance.id] ?? instance.params.enabled !== false;
    const v = enabled ? Number(instance.params.voltage ?? 5) : 0;
    const ma = Math.round(compState?.currentMa ?? 0);
    const overloaded = Boolean(compState?.overloaded);

    if (anim.psuSwitch && anim.psuSwitchSpring) {
      const sw = stepSpring(anim.psuSwitchSpring, enabled ? 1 : 0, 420, 26, dt);
      anim.psuSwitch.rotation.z = (sw - 0.5) * 0.36;
      const mat = anim.psuSwitch.material as THREE.MeshStandardMaterial;
      mat.emissiveIntensity = 0.1 + sw * 0.65;
    }
    if (anim.psuCvLedMat) anim.psuCvLedMat.emissiveIntensity = enabled && !overloaded ? 1.3 : 0.04;
    if (anim.psuCcLedMat) anim.psuCcLedMat.emissiveIntensity = overloaded ? 2.2 : 0.04;
    if (anim.psuCanvas && anim.psuTex) {
      const modeTag = !enabled ? "OFF" : overloaded ? "CC" : "CV";
      const txt = `${v.toFixed(1)}V|${ma}mA|${modeTag}`;
      if (txt !== anim.lastPsuText) {
        anim.lastPsuText = txt;
        const ctx = anim.psuCanvas.getContext("2d");
        if (ctx) {
          ctx.fillStyle = enabled ? "#071522" : "#080a0e";
          ctx.fillRect(0, 0, 256, 128);
          ctx.strokeStyle = overloaded ? "#e5484d" : "#2e3545";
          ctx.lineWidth = 5;
          ctx.strokeRect(3, 3, 250, 122);
          ctx.fillStyle = enabled ? "#5eead4" : "#4b5563";
          ctx.font = "bold 44px monospace";
          ctx.fillText(`${v.toFixed(1)} V`, 18, 58);
          ctx.fillStyle = overloaded ? "#fca5a5" : "#94a3b8";
          ctx.font = "22px monospace";
          ctx.fillText(`${ma} mA`, 20, 102);
          ctx.fillStyle = !enabled ? "#64748b" : overloaded ? "#e5484d" : "#27a644";
          ctx.font = "bold 22px monospace";
          ctx.fillText(modeTag, 196, 102);
          anim.psuTex.needsUpdate = true;
        }
      }
    }
  } else if (instance.type === "hc-sr04") {
    const distCm = sim?.sensorDistances[instance.id] ?? Number(instance.params.distanceCm ?? 35);
    const targetZ = sonarDistanceToLocalZ(distCm);
    if (anim.sonarTarget) {
      anim.sonarTarget.position.z += (targetZ - anim.sonarTarget.position.z) * Math.min(1, dt * 18);
    }
    if (anim.sonarTargetCanvas && anim.sonarTargetTex && anim.lastSonarDist !== Math.round(distCm)) {
      anim.lastSonarDist = Math.round(distCm);
      const ctx = anim.sonarTargetCanvas.getContext("2d");
      if (ctx) {
        ctx.clearRect(0, 0, 160, 54);
        ctx.fillStyle = "rgba(15, 16, 17, 0.88)";
        ctx.fillRect(4, 4, 152, 46);
        ctx.strokeStyle = "#818cf8";
        ctx.lineWidth = 3;
        ctx.strokeRect(4, 4, 152, 46);
        ctx.fillStyle = "#f7f8f8";
        ctx.font = "bold 24px monospace";
        ctx.textAlign = "center";
        ctx.fillText(`${Math.round(distCm)} cm`, 80, 35);
        anim.sonarTargetTex.needsUpdate = true;
      }
    }
    if (anim.sonarRings) {
      const lastPing = sim?.hcSr04PulseAtMs[instance.id] ?? 0;
      const active = Boolean(sim?.running && compState?.powered && lastPing > 0 && nowMs - lastPing < 900);
      anim.sonarRings.forEach((wave, idx) => {
        const mat = wave.material as THREE.MeshBasicMaterial;
        if (active) {
          const phase = (timeSec * 2.2 + idx / anim.sonarRings!.length) % 1;
          wave.position.z = -0.9 + phase * (targetZ + 0.9);
          const s = 0.8 + phase * 1.4;
          wave.scale.set(s, s, 1);
          mat.opacity = (1 - phase) * 0.72;
        } else {
          mat.opacity = 0;
        }
      });
    }
  } else if (instance.type === "dht22" && anim.dhtStatusLedMat) {
    const powered = Boolean(compState?.powered);
    const temp = Number(instance.params.tempC ?? 24);
    const hex = temp < 18 ? 0x38bdf8 : temp > 30 ? 0xf59e0b : 0x22c55e;
    anim.dhtStatusLedMat.color.setHex(hex);
    anim.dhtStatusLedMat.emissive.setHex(hex);
    anim.dhtStatusLedMat.emissiveIntensity = powered ? 1.0 : 0.05;
  }
}

export function getPinWorldPos(part: PartInstance, pinId: string): THREE.Vector3 {
  const pin = getPartDef(part.type).pins.find((p) => p.id === pinId);
  if (!pin) return new THREE.Vector3(part.x, 0.3, part.z);
  const rad = (part.rotationY * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const lx = pin.localPos[0];
  const lz = pin.localPos[2];
  const wx = part.x + lx * cos + lz * sin;
  const wz = part.z - lx * sin + lz * cos;
  return new THREE.Vector3(wx, pin.localPos[1], wz);
}

export function snapToGrid(v: number): number {
  return Math.round(v / PITCH) * PITCH;
}
