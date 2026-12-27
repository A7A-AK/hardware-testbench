import * as THREE from "three";
import { getPartDef, PITCH } from "../catalog/parts";
import type {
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
  pin: markShared(new THREE.CylinderGeometry(0.052, 0.052, 0.16, 8)),
  pinHit: markShared(new THREE.SphereGeometry(0.12, 6, 6)),
  mountPad: markShared(new THREE.CylinderGeometry(0.18, 0.18, 0.03, 10)),
  mountHole: markShared(new THREE.CylinderGeometry(0.1, 0.1, 0.04, 10)),
  icLeg: markShared(new THREE.BoxGeometry(0.06, 0.22, 0.06)),
  icspPin: markShared(new THREE.CylinderGeometry(0.035, 0.035, 0.34, 6)),
  bbHole: markShared(new THREE.BoxGeometry(0.125, 0.055, 0.125)),
  ledFloorGlow: markShared(new THREE.PlaneGeometry(2.4, 2.4)),
};

const SHARED_MAT = {
  pinPower: markShared(new THREE.MeshStandardMaterial({ color: 0xe05252, metalness: 0.72, roughness: 0.28 })),
  pinGround: markShared(new THREE.MeshStandardMaterial({ color: 0x64748b, metalness: 0.72, roughness: 0.28 })),
  pinAnalog: markShared(new THREE.MeshStandardMaterial({ color: 0xeab308, metalness: 0.72, roughness: 0.28 })),
  pinDefault: markShared(new THREE.MeshStandardMaterial({ color: 0xd9b86c, metalness: 0.72, roughness: 0.28 })),
  pinHit: markShared(new THREE.MeshBasicMaterial({ visible: false })),
  brass: markShared(new THREE.MeshStandardMaterial({ color: 0xd4a33b, metalness: 0.82, roughness: 0.26 })),
  steel: markShared(new THREE.MeshStandardMaterial({ color: 0xd4dce6, metalness: 0.86, roughness: 0.22 })),
  silver: markShared(new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.84, roughness: 0.25 })),
  darkPlastic: markShared(new THREE.MeshStandardMaterial({ color: 0x14151a, roughness: 0.62 })),
  icBody: markShared(new THREE.MeshStandardMaterial({ color: 0x14161b, roughness: 0.48 })),
  holeDark: markShared(new THREE.MeshStandardMaterial({ color: 0x090b0f, roughness: 0.9 })),
  bbHole: markShared(new THREE.MeshStandardMaterial({ color: 0x1b1d22, roughness: 0.78, metalness: 0.25 })),
  whiteGear: markShared(new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.42 })),
  hornWhite: markShared(new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 })),
  redPlastic: markShared(new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.38 })),
  meshDark: markShared(new THREE.MeshStandardMaterial({ color: 0x171b24, roughness: 0.9, metalness: 0.35 })),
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
  grad.addColorStop(0, "rgba(255,255,255,0.9)");
  grad.addColorStop(0.35, "rgba(255,255,255,0.35)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.userData.shared = true;
  CACHED_RADIAL_GLOW_TEX = tex;
  return tex;
}

// Cache static procedural silkscreen textures per part type so adding/reloading parts is instant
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

function makeRingMesh(w: number, d: number, color: number, y = 0.025): THREE.Mesh {
  const pad = 0.25;
  const shape = new THREE.Shape();
  const hw = w / 2 + pad;
  const hd = d / 2 + pad;
  shape.moveTo(-hw, -hd);
  shape.lineTo(hw, -hd);
  shape.lineTo(hw, hd);
  shape.lineTo(-hw, hd);
  shape.closePath();

  const hole = new THREE.Path();
  const iw = w / 2 + pad - 0.09;
  const id = d / 2 + pad - 0.09;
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
    opacity: 0.9,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = y;
  mesh.visible = false;
  return mesh;
}

function createPinMarker(
  partId: string,
  pinId: string,
  localPos: [number, number, number],
  role: string
): THREE.Mesh {
  const pinMat =
    role === "power"
      ? SHARED_MAT.pinPower
      : role === "ground"
      ? SHARED_MAT.pinGround
      : role === "analog"
      ? SHARED_MAT.pinAnalog
      : SHARED_MAT.pinDefault;

  const mesh = new THREE.Mesh(SHARED_GEO.pin, pinMat);
  mesh.position.set(localPos[0], localPos[1], localPos[2]);
  mesh.userData = { kind: "pin", partId, pinId };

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
    dummy.position.set(x, y + 0.08, z);
    dummy.updateMatrix();
    pads.setMatrixAt(i, dummy.matrix);
    dummy.position.set(x, y + 0.085, z);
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

  if (instance.type === "arduino-uno") {
    const tex = getCachedCanvasTexture("uno-pcb", 512, 384, (ctx, cw, ch) => {
      ctx.fillStyle = "#0b6476";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#107b90";
      ctx.lineWidth = 2;
      for (let i = 0; i < 14; i++) {
        ctx.beginPath();
        ctx.moveTo(150 + i * 18, 48);
        ctx.lineTo(150 + i * 18, 140);
        ctx.lineTo(210 + i * 12, 210);
        ctx.stroke();
      }
      ctx.strokeStyle = "#5eead4";
      ctx.lineWidth = 3;
      ctx.strokeRect(9, 9, cw - 18, ch - 18);
      ctx.fillStyle = "#f8fafc";
      ctx.font = "bold 22px Inter, sans-serif";
      ctx.fillText("ARDUINO", 125, 130);
      ctx.font = "600 16px Inter, sans-serif";
      ctx.fillStyle = "#bae6fd";
      ctx.fillText("UNO R3", 235, 130);
      ctx.font = "11px monospace";
      ctx.fillStyle = "#e0f2fe";
      ctx.fillText("DIGITAL (PWM ~)", 240, 64);
      ctx.fillText("GND 13 12 11 10 9 8   7 6 5 4 3 2 1 0", 195, 48);
      ctx.fillText("POWER", 210, ch - 60);
      ctx.fillText("3V3 5V GND VIN", 196, ch - 43);
      ctx.fillText("ANALOG IN", 335, ch - 60);
      ctx.fillText("A0 A1 A2 A3 A4 A5", 330, ch - 43);
      ctx.fillStyle = "#fef08a";
      ctx.font = "bold 10px monospace";
      ctx.fillText("RESET", 86, 65);
      ctx.fillText("L", 224, 106);
      ctx.fillText("TX", 224, 152);
      ctx.fillText("ON", 398, 152);
    });

    const pcb = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.16, d),
      new THREE.MeshStandardMaterial({
        color: 0x0d6b7d,
        map: tex ?? undefined,
        roughness: 0.42,
        metalness: 0.16,
      })
    );
    pcb.position.y = 0.12;
    pcb.castShadow = true;
    pcb.receiveShadow = true;
    group.add(pcb);

    addMountingHoles(group, [[-2.95, -2.25], [2.95, -2.25], [-2.95, 2.25], [2.95, 2.25]], 0.12);

    const usbShell = new THREE.Mesh(new THREE.BoxGeometry(1.58, 1.02, 1.18), SHARED_MAT.steel);
    usbShell.position.set(-w / 2 + 0.55, 0.71, -1.08);
    usbShell.castShadow = true;
    const usbPort = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.65, 0.78), SHARED_MAT.holeDark);
    usbPort.position.set(-w / 2 - 0.22, 0.71, -1.08);
    group.add(usbShell, usbPort);

    const barrel = new THREE.Mesh(new THREE.BoxGeometry(1.38, 0.96, 0.9), SHARED_MAT.darkPlastic);
    barrel.position.set(-w / 2 + 0.52, 0.68, 1.56);
    barrel.castShadow = true;
    const barrelPin = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.3, 8), SHARED_MAT.brass);
    barrelPin.rotation.z = Math.PI / 2;
    barrelPin.position.set(-w / 2 - 0.08, 0.68, 1.56);
    group.add(barrel, barrelPin);

    for (const cx of [-1.2, -0.55]) {
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.52, 12), SHARED_MAT.steel);
      cap.position.set(cx, 0.46, 1.45);
      group.add(cap);
    }

    const xtal = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.24, 0.36), SHARED_MAT.steel);
    xtal.position.set(-1.05, 0.32, -0.15);
    group.add(xtal);

    const ic = new THREE.Mesh(new THREE.BoxGeometry(3.45, 0.3, 0.82), SHARED_MAT.icBody);
    ic.position.set(1.2, 0.36, 0.85);
    ic.castShadow = true;
    group.add(ic);

    // Instanced 28 IC legs (1 draw call instead of 28)
    const icLegs = new THREE.InstancedMesh(SHARED_GEO.icLeg, SHARED_MAT.silver, 28);
    const dummy = new THREE.Object3D();
    let legIdx = 0;
    for (let i = 0; i < 14; i++) {
      const lx = 1.2 - 1.56 + i * 0.24;
      for (const lz of [0.85 - 0.46, 0.85 + 0.46]) {
        dummy.position.set(lx, 0.26, lz);
        dummy.updateMatrix();
        icLegs.setMatrixAt(legIdx++, dummy.matrix);
      }
    }
    icLegs.instanceMatrix.needsUpdate = true;
    group.add(icLegs);

    // Instanced 6 ICSP pins (1 draw call)
    const icsp = new THREE.InstancedMesh(SHARED_GEO.icspPin, SHARED_MAT.silver, 6);
    let pinIdx = 0;
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 3; c++) {
        dummy.position.set(2.8 + r * 0.22, 0.35, -0.22 + c * 0.22);
        dummy.updateMatrix();
        icsp.setMatrixAt(pinIdx++, dummy.matrix);
      }
    }
    icsp.instanceMatrix.needsUpdate = true;
    group.add(icsp);

    // Clickable Red Reset Button
    const resetBase = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.2, 0.46), SHARED_MAT.silver);
    resetBase.position.set(-2.05, 0.28, -2.02);
    const resetCap = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.17, 0.18, 12), SHARED_MAT.redPlastic);
    resetCap.position.set(-2.05, 0.42, -2.02);
    resetCap.userData = { kind: "part-interactive", action: "reset-board", partId: instance.id };
    group.add(resetBase, resetCap);
    anim.resetCap = resetCap;
    anim.resetSpring = { value: 0, velocity: 0 };

    const hTop1 = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.28, 0.28), SHARED_MAT.darkPlastic);
    hTop1.position.set(0.254, 0.32, -2.35);
    const hTop2 = new THREE.Mesh(new THREE.BoxGeometry(2.08, 0.28, 0.28), SHARED_MAT.darkPlastic);
    hTop2.position.set(2.31, 0.32, -2.35);
    const hBot1 = new THREE.Mesh(new THREE.BoxGeometry(1.34, 0.28, 0.28), SHARED_MAT.darkPlastic);
    hBot1.position.set(0, 0.32, 2.35);
    const hBot2 = new THREE.Mesh(new THREE.BoxGeometry(1.58, 0.28, 0.28), SHARED_MAT.darkPlastic);
    hBot2.position.set(2.06, 0.32, 2.35);
    group.add(hTop1, hTop2, hBot1, hBot2);

    anim.boardPwrLedMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, emissive: 0x22c55e, emissiveIntensity: 0.9 });
    const pwrLed = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.1, 0.12), anim.boardPwrLedMat);
    pwrLed.position.set(2.2, 0.24, -0.58);

    anim.boardUserLedMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, emissive: 0xf59e0b, emissiveIntensity: 0.04 });
    const d13Led = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.1, 0.12), anim.boardUserLedMat);
    d13Led.position.set(-0.25, 0.24, -1.42);

    anim.boardTxLedMat = new THREE.MeshStandardMaterial({ color: 0xfbbf24, emissive: 0xfbbf24, emissiveIntensity: 0.04 });
    const txLed = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.1, 0.12), anim.boardTxLedMat);
    txLed.position.set(-0.25, 0.24, -0.65);

    group.add(pwrLed, d13Led, txLed);
  } else if (instance.type === "esp32-devkit") {
    const tex = getCachedCanvasTexture("esp32-pcb", 512, 256, (ctx, cw, ch) => {
      ctx.fillStyle = "#16181e";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#343742";
      ctx.lineWidth = 3;
      ctx.strokeRect(6, 6, cw - 12, ch - 12);
      ctx.fillStyle = "#f1f5f9";
      ctx.font = "bold 16px Inter, sans-serif";
      ctx.fillText("ESP32 DEVKIT V1", 215, 122);
      ctx.font = "10px monospace";
      ctx.fillStyle = "#94a3b8";
      ctx.fillText("3.3V · Wi-Fi + BLE", 224, 141);
      ctx.fillStyle = "#fbbf24";
      ctx.font = "bold 10px monospace";
      ctx.fillText("EN", 415, 72);
      ctx.fillText("BOOT", 408, ch - 62);
    });

    const pcb = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.16, d),
      new THREE.MeshStandardMaterial({ color: 0x17191f, map: tex ?? undefined, roughness: 0.5 })
    );
    pcb.position.y = 0.14;
    pcb.castShadow = true;
    pcb.receiveShadow = true;
    group.add(pcb);

    const topShroud = new THREE.Mesh(new THREE.BoxGeometry(3.38, 0.2, 0.24), SHARED_MAT.darkPlastic);
    topShroud.position.set(0, 0.28, -1.12);
    const botShroud = new THREE.Mesh(new THREE.BoxGeometry(3.12, 0.2, 0.24), SHARED_MAT.darkPlastic);
    botShroud.position.set(-0.127, 0.28, 1.12);
    group.add(topShroud, botShroud);

    const shieldTex = getCachedCanvasTexture("esp32-shield", 256, 256, (ctx, cw, ch) => {
      ctx.fillStyle = "#b8c0cc";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#8d96a5";
      ctx.lineWidth = 5;
      ctx.strokeRect(9, 9, cw - 18, ch - 18);
      ctx.fillStyle = "#1e293b";
      ctx.font = "bold 23px Inter, sans-serif";
      ctx.fillText("ESP-WROOM-32", 34, 116);
      ctx.font = "14px monospace";
      ctx.fillStyle = "#334155";
      ctx.fillText("Wi-Fi · Bluetooth", 49, 148);
    });
    const shield = new THREE.Mesh(
      new THREE.BoxGeometry(1.78, 0.36, 1.84),
      new THREE.MeshStandardMaterial({
        color: 0xd1d5db,
        map: shieldTex ?? undefined,
        metalness: 0.82,
        roughness: 0.26,
      })
    );
    shield.position.set(-1.05, 0.4, 0);
    shield.castShadow = true;
    group.add(shield);

    const antSub = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.04, 1.8), SHARED_MAT.holeDark);
    antSub.position.set(-2.3, 0.23, 0);
    group.add(antSub);

    anim.antennaGlowMat = new THREE.MeshStandardMaterial({
      color: 0xd4a33b,
      emissive: 0x38bdf8,
      emissiveIntensity: 0,
      metalness: 0.72,
      roughness: 0.24,
    });
    for (let i = 0; i < 4; i++) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.05, 0.12), anim.antennaGlowMat);
      bar.position.set(-2.3, 0.26, -0.62 + i * 0.41);
      group.add(bar);
    }
    const spine = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.05, 1.38), anim.antennaGlowMat);
    spine.position.set(-2.52, 0.26, 0);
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

    const uart = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.14, 0.54), SHARED_MAT.icBody);
    uart.position.set(1.15, 0.27, 0);
    const reg = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.16, 0.62), SHARED_MAT.darkPlastic);
    reg.position.set(0.35, 0.28, 0.45);
    const usb = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.28, 0.82), SHARED_MAT.steel);
    usb.position.set(w / 2 - 0.16, 0.34, 0);
    group.add(uart, reg, usb);

    const enBase = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.16, 0.32), SHARED_MAT.silver);
    enBase.position.set(2.05, 0.28, -0.64);
    const enCap = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.12, 0.14, 10), SHARED_MAT.darkPlastic);
    enCap.position.set(2.05, 0.39, -0.64);
    enCap.userData = { kind: "part-interactive", action: "reset-board", partId: instance.id };
    anim.resetCap = enCap;
    anim.resetSpring = { value: 0, velocity: 0 };

    const bootBase = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.16, 0.32), SHARED_MAT.silver);
    bootBase.position.set(2.05, 0.28, 0.64);
    const bootCap = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.12, 0.14, 10), SHARED_MAT.darkPlastic);
    bootCap.position.set(2.05, 0.39, 0.64);
    group.add(enBase, enCap, bootBase, bootCap);

    anim.boardPwrLedMat = new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0xef4444, emissiveIntensity: 0.8 });
    const pwrLed = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.09, 0.12), anim.boardPwrLedMat);
    pwrLed.position.set(1.62, 0.25, 0.46);

    anim.boardUserLedMat = new THREE.MeshStandardMaterial({ color: 0x3b82f6, emissive: 0x3b82f6, emissiveIntensity: 0.05 });
    const gpio2Led = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.09, 0.12), anim.boardUserLedMat);
    gpio2Led.position.set(1.62, 0.25, -0.46);

    anim.boardTxLedMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, emissive: 0x38bdf8, emissiveIntensity: 0.04 });
    const txLed = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.08, 0.1), anim.boardTxLedMat);
    txLed.position.set(1.52, 0.25, 0);
    group.add(pwrLed, gpio2Led, txLed);
  } else if (instance.type === "breadboard-half") {
    const tex = getCachedCanvasTexture("breadboard-half", 512, 340, (ctx, cw, ch) => {
      ctx.fillStyle = "#efeee9";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#d5d3cb";
      ctx.lineWidth = 4;
      ctx.strokeRect(2, 2, cw - 4, ch - 4);
      ctx.fillStyle = "#2563eb";
      ctx.fillRect(23, 16, cw - 46, 4);
      ctx.fillRect(23, ch - 20, cw - 46, 4);
      ctx.fillStyle = "#dc2626";
      ctx.fillRect(23, 55, cw - 46, 4);
      ctx.fillRect(23, ch - 59, cw - 46, 4);
      ctx.font = "bold 12px monospace";
      ctx.fillStyle = "#dc2626";
      ctx.fillText("+", 9, 56);
      ctx.fillText("+", 9, ch - 51);
      ctx.fillStyle = "#2563eb";
      ctx.fillText("-", 10, 24);
      ctx.fillText("-", 10, ch - 13);
      ctx.fillStyle = "#d4d2c9";
      ctx.fillRect(0, ch / 2 - 8, cw, 16);
      ctx.fillStyle = "#64748b";
      ctx.font = "bold 9px monospace";
      for (const n of [1, 5, 10, 15, 20, 25, 30]) {
        const px = 28 + ((n - 1) / 29) * (cw - 56);
        ctx.fillText(String(n), px - 4, 74);
        ctx.fillText(String(n), px - 4, ch - 67);
      }
    });

    const body = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.84, d),
      new THREE.MeshStandardMaterial({ color: 0xf1f0eb, map: tex ?? undefined, roughness: 0.68 })
    );
    body.position.y = 0.42;
    body.castShadow = true;
    body.receiveShadow = true;
    group.add(body);

    const trench = new THREE.Mesh(
      new THREE.BoxGeometry(w - 0.1, 0.04, 0.26),
      new THREE.MeshStandardMaterial({ color: 0xcbc9c0, roughness: 0.85 })
    );
    trench.position.set(0, 0.835, 0);
    group.add(trench);

    const inst = new THREE.InstancedMesh(SHARED_GEO.bbHole, SHARED_MAT.bbHole, def.pins.length);
    const dummy = new THREE.Object3D();
    const pinIds: string[] = [];
    def.pins.forEach((p, idx) => {
      dummy.position.set(p.localPos[0], p.localPos[1], p.localPos[2]);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
      pinIds.push(p.id);
    });
    inst.instanceMatrix.needsUpdate = true;
    inst.userData = { kind: "breadboard-pins", partId: instance.id, pinIds };
    group.add(inst);
    breadboardInstanced = inst;
    breadboardPinIds = pinIds;
  } else if (instance.type === "dc-supply") {
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(w, 1.54, d),
      new THREE.MeshStandardMaterial({ color: 0x1b1e25, metalness: 0.45, roughness: 0.45 })
    );
    body.position.y = 0.77;
    body.castShadow = true;
    body.receiveShadow = true;
    group.add(body);

    if (typeof document !== "undefined") {
      const c = document.createElement("canvas");
      c.width = 256;
      c.height = 128;
      anim.psuCanvas = c;
      anim.psuTex = new THREE.CanvasTexture(c);
      anim.psuTex.colorSpace = THREE.SRGBColorSpace;
      const screen = new THREE.Mesh(
        new THREE.PlaneGeometry(2.45, 1.32),
        new THREE.MeshBasicMaterial({ map: anim.psuTex })
      );
      screen.rotation.x = -Math.PI / 2;
      screen.position.set(-0.68, 1.55, -0.35);
      group.add(screen);
    }

    const swHousing = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.14, 0.46), SHARED_MAT.holeDark);
    swHousing.position.set(-1.15, 1.56, 0.92);
    const swRocker = new THREE.Mesh(
      new THREE.BoxGeometry(0.56, 0.18, 0.34),
      new THREE.MeshStandardMaterial({ color: 0xdc2626, emissive: 0xef4444, emissiveIntensity: 0.45, roughness: 0.35 })
    );
    swRocker.position.set(-1.15, 1.65, 0.92);
    swRocker.userData = { kind: "part-interactive", action: "toggle-psu", partId: instance.id };
    group.add(swHousing, swRocker);
    anim.psuSwitch = swRocker;
    anim.psuSwitchSpring = { value: instance.params.enabled !== false ? 1 : 0, velocity: 0 };

    anim.psuCcLedMat = new THREE.MeshStandardMaterial({ color: 0xe5484d, emissive: 0xe5484d, emissiveIntensity: 0.05 });
    const ccLed = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.08, 10), anim.psuCcLedMat);
    ccLed.position.set(0.15, 1.56, 0.92);
    group.add(ccLed);

    const redPost = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.26, 0.34, 14), SHARED_MAT.redPlastic);
    redPost.position.set(1.55, 1.68, -0.55);
    const redHole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.36, 10), SHARED_MAT.brass);
    redHole.position.set(1.55, 1.69, -0.55);

    const blkPost = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.26, 0.34, 14), SHARED_MAT.darkPlastic);
    blkPost.position.set(1.55, 1.68, 0.55);
    const blkHole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.36, 10), SHARED_MAT.brass);
    blkHole.position.set(1.55, 1.69, 0.55);
    group.add(redPost, redHole, blkPost, blkHole);
  } else if (instance.type === "resistor") {
    const profile = [
      new THREE.Vector2(0.04, -0.52),
      new THREE.Vector2(0.22, -0.48),
      new THREE.Vector2(0.24, -0.34),
      new THREE.Vector2(0.19, -0.22),
      new THREE.Vector2(0.19, 0.22),
      new THREE.Vector2(0.24, 0.34),
      new THREE.Vector2(0.22, 0.48),
      new THREE.Vector2(0.04, 0.52),
    ];
    anim.resistorBodyMat = new THREE.MeshStandardMaterial({
      color: 0xd9c29b,
      emissive: 0xef4444,
      emissiveIntensity: 0,
      roughness: 0.48,
    });
    const body = new THREE.Mesh(new THREE.LatheGeometry(profile, 14), anim.resistorBodyMat);
    body.rotation.z = Math.PI / 2;
    body.position.y = 0.38;
    body.castShadow = true;
    group.add(body);

    const bands = resistorColorBands(Number(instance.params.ohms ?? 220));
    const bandSpec: Array<[number, number]> = [
      [-0.36, 0.236],
      [-0.14, 0.198],
      [0.08, 0.198],
      [0.36, 0.236],
    ];
    bands.forEach((hex, idx) => {
      const [bx, br] = bandSpec[idx]!;
      const ring = new THREE.Mesh(
        new THREE.CylinderGeometry(br, br, 0.085, 14),
        new THREE.MeshStandardMaterial({ color: hex, roughness: 0.35 })
      );
      ring.rotation.z = Math.PI / 2;
      ring.position.set(bx, 0.38, 0);
      group.add(ring);
    });

    const horizLead = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 1.7, 8), SHARED_MAT.steel);
    horizLead.rotation.z = Math.PI / 2;
    horizLead.position.y = 0.38;
    const legL = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.24, 8), SHARED_MAT.steel);
    legL.position.set(-0.85, 0.28, 0);
    const legR = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.24, 8), SHARED_MAT.steel);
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

    const holder = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.34, 0.14, 14), SHARED_MAT.darkPlastic);
    holder.position.y = 0.1;
    const anvil = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.34, 0.06), SHARED_MAT.silver);
    anvil.position.set(0.08, 0.36, 0);
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.3, 0.05), SHARED_MAT.silver);
    post.position.set(-0.09, 0.34, 0);
    group.add(holder, anvil, post);

    anim.ledDomeMat = new THREE.MeshStandardMaterial({
      color: hex,
      emissive: hex,
      emissiveIntensity: 0.06,
      transparent: true,
      opacity: 0.78,
      roughness: 0.14,
      metalness: 0.05,
    });
    const flange = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.08, 14), anim.ledDomeMat);
    flange.position.y = 0.22;
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.255, 0.255, 0.44, 14), anim.ledDomeMat);
    cyl.position.y = 0.46;
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.255, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2), anim.ledDomeMat);
    dome.position.y = 0.68;
    group.add(flange, cyl, dome);

    // Zero-cost volumetric halo + baked radial floor glow (replaces expensive dynamic PointLight)
    anim.ledHaloMat = new THREE.MeshBasicMaterial({
      color: hex,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const halo = new THREE.Mesh(new THREE.SphereGeometry(0.56, 12, 10), anim.ledHaloMat);
    halo.position.y = 0.62;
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
    floorGlow.position.y = 0.03;
    group.add(floorGlow);
  } else if (instance.type === "servo-sg90") {
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(2.3, 2.22, 1.22),
      new THREE.MeshStandardMaterial({ color: 0x1d4ed8, transparent: true, opacity: 0.82, roughness: 0.28 })
    );
    body.position.y = 1.11;
    body.castShadow = true;
    group.add(body);

    const g1 = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.22, 12), SHARED_MAT.whiteGear);
    g1.position.set(-0.55, 1.92, 0);
    const g2 = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.22, 10), SHARED_MAT.whiteGear);
    g2.position.set(0.05, 1.88, 0.14);
    const g3 = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.22, 10), SHARED_MAT.whiteGear);
    g3.position.set(0.5, 1.84, -0.1);
    group.add(g1, g2, g3);

    const ear = new THREE.Mesh(
      new THREE.BoxGeometry(3.2, 0.22, 1.22),
      new THREE.MeshStandardMaterial({ color: 0x1e40af, roughness: 0.38 })
    );
    ear.position.y = 1.66;
    const boss = new THREE.Mesh(
      new THREE.CylinderGeometry(0.55, 0.55, 0.42, 16),
      new THREE.MeshStandardMaterial({ color: 0x2563eb, transparent: true, opacity: 0.88, roughness: 0.3 })
    );
    boss.position.set(-0.55, 2.38, 0);
    const subBoss = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.24, 0.32, 12),
      new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.3 })
    );
    subBoss.position.set(0.05, 2.32, 0);
    group.add(ear, boss, subBoss);

    const wireColors = [0x78350f, 0xdc2626, 0xf97316];
    wireColors.forEach((col, i) => {
      const seg = new THREE.Mesh(
        new THREE.BoxGeometry(0.32, 0.08, 0.09),
        new THREE.MeshStandardMaterial({ color: col, roughness: 0.55 })
      );
      seg.position.set(1.25, 0.24, -PITCH + i * PITCH);
      group.add(seg);
    });
    const hdr = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.26, 0.8), SHARED_MAT.darkPlastic);
    hdr.position.set(1.38, 0.22, 0);
    group.add(hdr);

    const hornGroup = new THREE.Group();
    hornGroup.position.set(-0.55, 2.66, 0);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.18, 14), SHARED_MAT.hornWhite);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.13, 0.26), SHARED_MAT.hornWhite);
    arm.position.x = 0.68;
    const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.13, 10), SHARED_MAT.hornWhite);
    tip.position.x = 1.42;
    const screw = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.21, 10), SHARED_MAT.brass);
    hornGroup.add(hub, arm, tip, screw);
    group.add(hornGroup);
    anim.servoHorn = hornGroup;
    anim.servoPhysics = { angle: Number(instance.params.angle ?? 90), velocity: 0 };
  } else if (instance.type === "buzzer") {
    const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.72, 0.86, 20), SHARED_MAT.darkPlastic);
    housing.position.y = 0.45;
    housing.castShadow = true;
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.05, 14), SHARED_MAT.brass);
    disc.position.y = 0.85;
    group.add(housing, disc);
    anim.buzzerDisc = disc;

    anim.buzzerRings = [];
    for (let i = 0; i < 3; i++) {
      const waveRing = new THREE.Mesh(
        new THREE.RingGeometry(0.72, 0.84, 24),
        new THREE.MeshBasicMaterial({ color: 0x828fff, transparent: true, opacity: 0, side: THREE.DoubleSide })
      );
      waveRing.rotation.x = -Math.PI / 2;
      waveRing.position.y = 0.94 + i * 0.03;
      group.add(waveRing);
      anim.buzzerRings.push(waveRing);
    }
  } else if (instance.type === "oled-ssd1306") {
    const pcb = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.16, d),
      new THREE.MeshStandardMaterial({ color: 0x123262, roughness: 0.45 })
    );
    pcb.position.y = 0.12;
    pcb.castShadow = true;
    group.add(pcb);

    addMountingHoles(group, [[-1.12, -1.14], [1.12, -1.14], [-1.12, 1.14], [1.12, 1.14]], 0.12);

    const flex = new THREE.Mesh(
      new THREE.BoxGeometry(1.15, 0.04, 0.32),
      new THREE.MeshStandardMaterial({ color: 0xb45309, metalness: 0.4, roughness: 0.45 })
    );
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
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.4, 1.1), SHARED_MAT.darkPlastic);
    base.position.y = 0.22;
    base.castShadow = true;
    const plate = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.06, 1.12), SHARED_MAT.silver);
    plate.position.y = 0.44;
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.34, 0.32, 16), SHARED_MAT.icBody);
    cap.position.y = 0.6;
    cap.userData = { kind: "part-interactive", action: "press-button", partId: instance.id };
    group.add(base, plate, cap);
    anim.buttonCap = cap;
    anim.buttonSpring = { value: 0, velocity: 0 };
  } else if (instance.type === "potentiometer") {
    const dialTex = getCachedCanvasTexture("pot-dial", 128, 128, (ctx, cw, ch) => {
      ctx.fillStyle = "#172554";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#60a5fa";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cw / 2, ch / 2, 51, Math.PI * 0.75, Math.PI * 2.25);
      ctx.stroke();
      ctx.fillStyle = "#cbd5e1";
      ctx.font = "bold 11px monospace";
      ctx.fillText("0", 21, 107);
      ctx.fillText("100", 92, 107);
    });
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.86, 0.86, 0.56, 20),
      new THREE.MeshStandardMaterial({ color: 0x1e3a8a, map: dialTex ?? undefined, roughness: 0.45 })
    );
    body.position.y = 0.3;
    body.castShadow = true;
    const hexNut = new THREE.Mesh(new THREE.CylinderGeometry(0.54, 0.54, 0.16, 6), SHARED_MAT.steel);
    hexNut.position.y = 0.64;
    group.add(body, hexNut);

    const knobGroup = new THREE.Group();
    knobGroup.position.set(0, 0.72, 0);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.5, 0.72, 16), SHARED_MAT.icBody);
    shaft.position.y = 0.36;
    shaft.userData = { kind: "part-interactive", action: "drag-pot", partId: instance.id };
    const topCap = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.04, 16), SHARED_MAT.silver);
    topCap.position.y = 0.73;
    const pointer = new THREE.Mesh(
      new THREE.BoxGeometry(0.08, 0.06, 0.36),
      new THREE.MeshStandardMaterial({ color: 0xf8fafc, emissive: 0x828fff, emissiveIntensity: 0.45 })
    );
    pointer.position.set(0, 0.76, -0.15);
    knobGroup.add(shaft, topCap, pointer);
    group.add(knobGroup);
    anim.potKnob = knobGroup;
    anim.potSpring = { value: Number(instance.params.position ?? 0.5), velocity: 0 };
  } else if (instance.type === "hc-sr04") {
    const tex = getCachedCanvasTexture("hc-sr04", 256, 128, (ctx, cw, ch) => {
      ctx.fillStyle = "#1d4ed8";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#93c5fd";
      ctx.lineWidth = 2;
      ctx.strokeRect(4, 4, cw - 8, ch - 8);
      ctx.fillStyle = "#f8fafc";
      ctx.font = "bold 13px monospace";
      ctx.fillText("HC-SR04", 99, 26);
      ctx.font = "bold 11px monospace";
      ctx.fillText("T", 23, 112);
      ctx.fillText("R", 223, 112);
    });
    const pcb = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.16, d),
      new THREE.MeshStandardMaterial({ color: 0x1e40af, map: tex ?? undefined, roughness: 0.45 })
    );
    pcb.position.y = 0.12;
    pcb.castShadow = true;
    const xtal = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.24, 0.24), SHARED_MAT.steel);
    xtal.position.set(0, 0.32, -0.45);
    group.add(pcb, xtal);

    for (const sx of [-1.22, 1.22]) {
      const can = new THREE.Mesh(new THREE.CylinderGeometry(0.74, 0.74, 1.15, 20), SHARED_MAT.steel);
      can.position.set(sx, 0.76, -0.1);
      can.castShadow = true;
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.66, 0.07, 8, 20), SHARED_MAT.steel);
      rim.rotation.x = Math.PI / 2;
      rim.position.set(sx, 1.34, -0.1);
      const grille = new THREE.Mesh(new THREE.CylinderGeometry(0.61, 0.61, 0.04, 16), SHARED_MAT.meshDark);
      grille.position.set(sx, 1.32, -0.1);
      group.add(can, rim, grille);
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
    const stand = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.1, 0.45), SHARED_MAT.darkPlastic);
    stand.position.y = 0.05;
    const paddle = new THREE.Mesh(
      new THREE.BoxGeometry(1.8, 1.45, 0.08),
      new THREE.MeshStandardMaterial({ color: 0x5e6ad2, transparent: true, opacity: 0.32, roughness: 0.2, side: THREE.DoubleSide })
    );
    paddle.position.y = 0.82;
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
      badge.position.set(0, 1.22, 0.06);
      badge.userData = { kind: "part-interactive", action: "drag-sonar-target", partId: instance.id };
      targetGroup.add(badge);
    }

    group.add(targetGroup);
    anim.sonarTarget = targetGroup;
  } else if (instance.type === "dht22") {
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, 0.82, 1.92), SHARED_MAT.whiteGear);
    body.position.set(0, 0.43, -0.15);
    body.castShadow = true;
    const tab = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.24, 0.46), SHARED_MAT.whiteGear);
    tab.position.set(0, 0.14, -1.32);
    const tabHole = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.28, 10), SHARED_MAT.holeDark);
    tabHole.position.set(0, 0.14, -1.32);
    const cavity = new THREE.Mesh(new THREE.BoxGeometry(1.16, 0.06, 1.32), SHARED_MAT.meshDark);
    cavity.position.set(0, 0.835, -0.18);
    group.add(body, tab, tabHole, cavity);

    for (let r = 0; r < 4; r++) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.08, 0.12), SHARED_MAT.hornWhite);
      slat.position.set(0, 0.86, -0.66 + r * 0.34);
      slat.rotation.x = 0.22;
      group.add(slat);
    }

    anim.dhtStatusLedMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x38bdf8, emissiveIntensity: 0.5 });
    const led = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.05, 10), anim.dhtStatusLedMat);
    led.position.set(0.5, 0.86, 0.62);
    group.add(led);
  }

  if (instance.type !== "breadboard-half") {
    for (const pin of def.pins) {
      const pm = createPinMarker(instance.id, pin.id, pin.localPos, pin.role);
      group.add(pm);
      pinMeshes.set(pin.id, pm);
    }
  }

  const selectionRing = makeRingMesh(w, d, 0x5e6ad2, 0.025);
  const faultRing = makeRingMesh(w, d, 0xe5484d, 0.032);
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
      anim.ledDomeMat.emissiveIntensity = 0.06 + smoothBright * 2.6;
      anim.ledDomeMat.opacity = 0.78 + smoothBright * 0.16;
      if (anim.ledHaloMat && anim.ledHaloMesh) {
        anim.ledHaloMat.opacity = smoothBright * 0.32;
        const s = 0.85 + smoothBright * 0.35;
        anim.ledHaloMesh.scale.set(s, s, s);
      }
      if (anim.ledFloorGlowMat) {
        anim.ledFloorGlowMat.opacity = smoothBright * 0.42;
      }
    }
  } else if (instance.type === "resistor" && anim.resistorBodyMat) {
    const mw = compState?.powerMw ?? 0;
    const heat = mw > 250 ? Math.min(1, (mw - 250) / 500) : 0;
    anim.resistorBodyMat.emissiveIntensity = heat * (0.8 + 0.2 * Math.sin(timeSec * 8));
  } else if (instance.type === "servo-sg90" && anim.servoHorn) {
    const targetAngle = sim?.servoAngles[instance.id] ?? Number(instance.params.angle ?? 90);
    const angle = anim.servoPhysics
      ? stepServoPhysics(anim.servoPhysics, targetAngle, 500, dt)
      : targetAngle;
    anim.servoHorn.rotation.y = -((angle - 90) * Math.PI) / 180;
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
      anim.buzzerDisc.position.y = freq > 0 ? 0.85 + Math.sin(timeSec * 90) * 0.012 : 0.85;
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
    anim.buttonCap.position.y = 0.6 - travel * 0.13;
  } else if (instance.type === "potentiometer" && anim.potKnob && anim.potSpring) {
    const targetPos = sim?.potPositions[instance.id] ?? Number(instance.params.position ?? 0.5);
    const smoothPos = stepSpring(anim.potSpring, targetPos, 280, 26, dt);
    anim.potKnob.rotation.y = -((smoothPos - 0.5) * 270 * Math.PI) / 180;
  } else if (instance.type === "arduino-uno") {
    const bp = electrical.boardPower[instance.id];
    if (anim.boardPwrLedMat) anim.boardPwrLedMat.emissiveIntensity = bp?.powered ? 1.15 : 0.03;
    if (anim.boardUserLedMat) {
      const d13 = sim?.boardPinStates[instance.id]?.["D13"];
      anim.boardUserLedMat.emissiveIntensity =
        bp?.powered && d13 && d13.mode === "OUTPUT" && d13.pwmDuty > 0.1 ? 2.0 : 0.04;
    }
    if (anim.boardTxLedMat) {
      const lastTx = sim?.serialTxAtMs[instance.id] ?? 0;
      anim.boardTxLedMat.emissiveIntensity = bp?.powered && lastTx > 0 && nowMs - lastTx < 140 ? 2.2 : 0.03;
    }
    if (anim.resetCap && anim.resetSpring) {
      const pressed = Boolean(anim.resetPressUntil && nowMs < anim.resetPressUntil);
      const t = stepSpring(anim.resetSpring, pressed ? 1 : 0, 520, 28, dt);
      anim.resetCap.position.y = 0.42 - t * 0.08;
    }
  } else if (instance.type === "esp32-devkit") {
    const bp = electrical.boardPower[instance.id];
    if (anim.boardPwrLedMat) anim.boardPwrLedMat.emissiveIntensity = bp?.powered ? 1.1 : 0.03;
    if (anim.boardUserLedMat) {
      const g2 = sim?.boardPinStates[instance.id]?.["GPIO2"];
      anim.boardUserLedMat.emissiveIntensity =
        bp?.powered && g2 && g2.mode === "OUTPUT" && g2.pwmDuty > 0.1 ? 2.0 : 0.04;
    }
    if (anim.boardTxLedMat) {
      const lastTx = sim?.serialTxAtMs[instance.id] ?? 0;
      anim.boardTxLedMat.emissiveIntensity = bp?.powered && lastTx > 0 && nowMs - lastTx < 140 ? 2.0 : 0.03;
    }
    if (anim.resetCap && anim.resetSpring) {
      const pressed = Boolean(anim.resetPressUntil && nowMs < anim.resetPressUntil);
      const t = stepSpring(anim.resetSpring, pressed ? 1 : 0, 520, 28, dt);
      anim.resetCap.position.y = 0.39 - t * 0.06;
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
      anim.antennaGlowMat.emissiveIntensity = active ? 1.6 * pulse : 0;
      if (active) anim.antennaGlowMat.emissive.setHex(rfColor);
      if (anim.rfRings) {
        anim.rfRings.forEach((ring, idx) => {
          const mat = ring.material as THREE.MeshBasicMaterial;
          if (active) {
            const phase = (timeSec * 1.4 + idx * 0.5) % 1;
            const s = 1 + phase * 3.0;
            ring.scale.set(s, s, 1);
            mat.color.setHex(rfColor);
            mat.opacity = (1 - phase) * 0.6;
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
      mat.emissiveIntensity = 0.08 + sw * 0.6;
    }
    if (anim.psuCcLedMat) anim.psuCcLedMat.emissiveIntensity = overloaded ? 2.0 : 0.04;
    if (anim.psuCanvas && anim.psuTex) {
      const modeTag = !enabled ? "OFF" : overloaded ? "CC" : "CV";
      const txt = `${v.toFixed(1)}V|${ma}mA|${modeTag}`;
      if (txt !== anim.lastPsuText) {
        anim.lastPsuText = txt;
        const ctx = anim.psuCanvas.getContext("2d");
        if (ctx) {
          ctx.fillStyle = enabled ? "#06111c" : "#07080b";
          ctx.fillRect(0, 0, 256, 128);
          ctx.strokeStyle = overloaded ? "#e5484d" : "#23252a";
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
        ctx.fillStyle = "rgba(15, 16, 17, 0.85)";
        ctx.fillRect(4, 4, 152, 46);
        ctx.strokeStyle = "#5e6ad2";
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
          mat.opacity = (1 - phase) * 0.7;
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
    anim.dhtStatusLedMat.emissiveIntensity = powered ? 0.9 : 0.04;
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
