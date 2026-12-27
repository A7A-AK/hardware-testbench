import * as THREE from "three";
import { getPartDef, PITCH } from "../catalog/parts";
import type {
  ElectricalReport,
  PartInstance,
  SimulationSnapshot,
} from "../types/circuit";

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

export interface PartAnimRefs {
  ledDomeMat?: THREE.MeshStandardMaterial;
  ledGlowLight?: THREE.PointLight;
  ledBaseColor?: number;
  boardPwrLedMat?: THREE.MeshStandardMaterial;
  boardUserLedMat?: THREE.MeshStandardMaterial;
  antennaGlowMat?: THREE.MeshStandardMaterial;
  servoHorn?: THREE.Group;
  buzzerRing?: THREE.Mesh;
  oledCanvas?: HTMLCanvasElement;
  oledTex?: THREE.CanvasTexture;
  buttonCap?: THREE.Mesh;
  potKnob?: THREE.Group;
  psuCanvas?: HTMLCanvasElement;
  psuTex?: THREE.CanvasTexture;
  lastPsuText?: string;
}

export interface PartMeshHandle {
  partId: string;
  group: THREE.Group;
  pinMeshes: Map<string, THREE.Mesh>;
  breadboardInstanced?: THREE.InstancedMesh;
  breadboardPinIds?: string[];
  selectionRing: THREE.Mesh;
  faultRing: THREE.Mesh;
  anim: PartAnimRefs;
}

function makeCanvasTexture(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void
): THREE.CanvasTexture | null {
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
  return tex;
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
    opacity: 0.9,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = y;
  mesh.visible = false;
  return mesh;
}

const PIN_GEO = new THREE.CylinderGeometry(0.055, 0.055, 0.14, 10);
const PIN_HIT_GEO = new THREE.SphereGeometry(0.115, 8, 8);

function createPinMarker(
  partId: string,
  pinId: string,
  localPos: [number, number, number],
  role: string
): THREE.Mesh {
  const color =
    role === "power"
      ? 0xe05252
      : role === "ground"
      ? 0x4b5563
      : role === "analog"
      ? 0xd4a33b
      : 0xd9b86c;

  const pinMat = new THREE.MeshStandardMaterial({
    color,
    metalness: 0.65,
    roughness: 0.3,
  });
  const mesh = new THREE.Mesh(PIN_GEO, pinMat);
  mesh.position.set(localPos[0], localPos[1], localPos[2]);
  mesh.userData = { kind: "pin", partId, pinId };

  // Slightly larger transparent hitbox so clicking pins in 3D feels effortless
  const hit = new THREE.Mesh(
    PIN_HIT_GEO,
    new THREE.MeshBasicMaterial({ visible: false })
  );
  hit.userData = { kind: "pin", partId, pinId };
  mesh.add(hit);
  return mesh;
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
    const tex = makeCanvasTexture(512, 384, (ctx, cw, ch) => {
      ctx.fillStyle = "#0e6b7c";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#53b8c8";
      ctx.lineWidth = 4;
      ctx.strokeRect(10, 10, cw - 20, ch - 20);
      ctx.fillStyle = "#f0f9ff";
      ctx.font = "bold 28px Inter, sans-serif";
      ctx.fillText("ARDUINO UNO R3", 130, 175);
      ctx.font = "16px monospace";
      ctx.fillStyle = "#bae6fd";
      ctx.fillText("5V LOGIC · ATmega328P", 145, 205);
      ctx.fillText("GND D13..D8   D7..D0", 160, 44);
      ctx.fillText("3V3 5V GND VIN   A0..A5", 160, ch - 26);
    });
    const pcb = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.16, d),
      new THREE.MeshStandardMaterial({
        color: 0x0e6b7c,
        map: tex ?? undefined,
        roughness: 0.45,
        metalness: 0.15,
      })
    );
    pcb.position.y = 0.12;
    pcb.castShadow = true;
    pcb.receiveShadow = true;
    group.add(pcb);

    // USB-B connector & Barrel jack
    const usb = new THREE.Mesh(
      new THREE.BoxGeometry(1.55, 1.0, 1.15),
      new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.85, roughness: 0.25 })
    );
    usb.position.set(-w / 2 + 0.55, 0.7, -1.1);
    group.add(usb);

    const barrel = new THREE.Mesh(
      new THREE.BoxGeometry(1.35, 0.95, 0.9),
      new THREE.MeshStandardMaterial({ color: 0x18191d, roughness: 0.6 })
    );
    barrel.position.set(-w / 2 + 0.5, 0.68, 1.55);
    group.add(barrel);

    // ATmega328P DIP IC
    const ic = new THREE.Mesh(
      new THREE.BoxGeometry(3.3, 0.28, 0.85),
      new THREE.MeshStandardMaterial({ color: 0x141518, roughness: 0.5 })
    );
    ic.position.set(1.15, 0.34, 0.65);
    group.add(ic);

    // Black header strips
    const headerMat = new THREE.MeshStandardMaterial({ color: 0x16171a, roughness: 0.7 });
    const hTop1 = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.24, 0.28), headerMat);
    hTop1.position.set(0.25, 0.32, -2.35);
    const hTop2 = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.24, 0.28), headerMat);
    hTop2.position.set(2.31, 0.32, -2.35);
    const hBot1 = new THREE.Mesh(new THREE.BoxGeometry(1.32, 0.24, 0.28), headerMat);
    hBot1.position.set(0, 0.32, 2.35);
    const hBot2 = new THREE.Mesh(new THREE.BoxGeometry(1.56, 0.24, 0.28), headerMat);
    hBot2.position.set(2.06, 0.32, 2.35);
    group.add(hTop1, hTop2, hBot1, hBot2);

    // Onboard Power & D13 LEDs
    anim.boardPwrLedMat = new THREE.MeshStandardMaterial({
      color: 0x22c55e,
      emissive: 0x22c55e,
      emissiveIntensity: 0.8,
    });
    const pwrLed = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.12, 0.14), anim.boardPwrLedMat);
    pwrLed.position.set(2.2, 0.24, -0.7);
    group.add(pwrLed);

    anim.boardUserLedMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.05,
    });
    const d13Led = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.12, 0.14), anim.boardUserLedMat);
    d13Led.position.set(-0.25, 0.24, -1.55);
    group.add(d13Led);
  } else if (instance.type === "esp32-devkit") {
    const tex = makeCanvasTexture(512, 256, (ctx, cw, ch) => {
      ctx.fillStyle = "#17191f";
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = "#343742";
      ctx.lineWidth = 4;
      ctx.strokeRect(8, 8, cw - 16, ch - 16);
      ctx.fillStyle = "#e2e8f0";
      ctx.font = "bold 20px monospace";
      ctx.fillText("ESP32 DEVKIT V1", 185, 134);
      ctx.font = "13px monospace";
      ctx.fillStyle = "#94a3b8";
      ctx.fillText("3.3V · Wi-Fi + BT", 198, 158);
    });
    const pcb = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.16, d),
      new THREE.MeshStandardMaterial({ color: 0x17191f, map: tex ?? undefined, roughness: 0.55 })
    );
    pcb.position.y = 0.14;
    pcb.castShadow = true;
    pcb.receiveShadow = true;
    group.add(pcb);

    // ESP-WROOM-32 brushed metal RF shield
    const shieldTex = makeCanvasTexture(256, 256, (ctx, cw, ch) => {
      ctx.fillStyle = "#adb5bd";
      ctx.fillRect(0, 0, cw, ch);
      ctx.fillStyle = "#1e293b";
      ctx.font = "bold 24px Inter, sans-serif";
      ctx.fillText("ESP-WROOM-32", 30, 118);
      ctx.font = "16px monospace";
      ctx.fillText("Wi-Fi / BLE", 68, 152);
    });
    const shield = new THREE.Mesh(
      new THREE.BoxGeometry(1.75, 0.34, 1.85),
      new THREE.MeshStandardMaterial({
        color: 0xd1d5db,
        map: shieldTex ?? undefined,
        metalness: 0.78,
        roughness: 0.3,
      })
    );
    shield.position.set(-1.1, 0.38, 0);
    group.add(shield);

    // PCB Antenna region + live radio glow indicator
    const antPad = new THREE.Mesh(
      new THREE.BoxGeometry(0.75, 0.04, 1.75),
      new THREE.MeshStandardMaterial({ color: 0x1e2028, roughness: 0.5 })
    );
    antPad.position.set(-2.32, 0.24, 0);
    group.add(antPad);

    anim.antennaGlowMat = new THREE.MeshStandardMaterial({
      color: 0xd4a33b,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.0,
      metalness: 0.4,
      roughness: 0.25,
    });
    const antTrace = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.06, 1.35), anim.antennaGlowMat);
    antTrace.position.set(-2.32, 0.27, 0);
    group.add(antTrace);

    // Micro-USB port
    const usb = new THREE.Mesh(
      new THREE.BoxGeometry(0.65, 0.28, 0.8),
      new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.85, roughness: 0.25 })
    );
    usb.position.set(w / 2 - 0.15, 0.32, 0);
    group.add(usb);

    // Onboard Power (red) & GPIO2 (blue) LEDs
    anim.boardPwrLedMat = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0xef4444,
      emissiveIntensity: 0.7,
    });
    const pwrLed = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.1, 0.14), anim.boardPwrLedMat);
    pwrLed.position.set(1.9, 0.25, 0.55);
    group.add(pwrLed);

    anim.boardUserLedMat = new THREE.MeshStandardMaterial({
      color: 0x3b82f6,
      emissive: 0x3b82f6,
      emissiveIntensity: 0.05,
    });
    const gpio2Led = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.1, 0.14), anim.boardUserLedMat);
    gpio2Led.position.set(1.9, 0.25, -0.55);
    group.add(gpio2Led);
  } else if (instance.type === "breadboard-half") {
    const tex = makeCanvasTexture(1024, 680, (ctx, cw, ch) => {
      ctx.fillStyle = "#ecebe6";
      ctx.fillRect(0, 0, cw, ch);
      // Red & blue rail stripes
      ctx.fillStyle = "#2563eb";
      ctx.fillRect(42, 34, cw - 84, 8);
      ctx.fillRect(42, ch - 42, cw - 84, 8);
      ctx.fillStyle = "#dc2626";
      ctx.fillRect(42, 108, cw - 84, 8);
      ctx.fillRect(42, ch - 116, cw - 84, 8);
      // Center trench shadow
      ctx.fillStyle = "#d4d2cb";
      ctx.fillRect(0, ch / 2 - 14, cw, 28);
      ctx.fillStyle = "#64748b";
      ctx.font = "bold 18px monospace";
      for (const n of [1, 5, 10, 15, 20, 25, 30]) {
        const px = 56 + ((n - 1) / 29) * (cw - 112);
        ctx.fillText(String(n), px - 8, 146);
        ctx.fillText(String(n), px - 8, ch - 134);
      }
    });
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.84, d),
      new THREE.MeshStandardMaterial({ color: 0xeeede8, map: tex ?? undefined, roughness: 0.72 })
    );
    body.position.y = 0.42;
    body.castShadow = true;
    body.receiveShadow = true;
    group.add(body);

    // Efficient InstancedMesh for all 400 breadboard tie-points (1 draw call)
    const holeGeo = new THREE.BoxGeometry(0.12, 0.06, 0.12);
    const holeMat = new THREE.MeshStandardMaterial({ color: 0x1e2025, roughness: 0.8 });
    const inst = new THREE.InstancedMesh(holeGeo, holeMat, def.pins.length);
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
      new THREE.BoxGeometry(w, 1.5, d),
      new THREE.MeshStandardMaterial({ color: 0x1e2028, metalness: 0.4, roughness: 0.5 })
    );
    body.position.y = 0.75;
    body.castShadow = true;
    group.add(body);

    if (typeof document !== "undefined") {
      const c = document.createElement("canvas");
      c.width = 256;
      c.height = 128;
      anim.psuCanvas = c;
      anim.psuTex = new THREE.CanvasTexture(c);
      anim.psuTex.colorSpace = THREE.SRGBColorSpace;
      const screen = new THREE.Mesh(
        new THREE.PlaneGeometry(2.3, 1.25),
        new THREE.MeshBasicMaterial({ map: anim.psuTex })
      );
      screen.rotation.x = -Math.PI / 2;
      screen.position.set(-0.55, 1.51, 0);
      group.add(screen);
    }

    const redPost = new THREE.Mesh(
      new THREE.CylinderGeometry(0.22, 0.22, 0.25, 16),
      new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.4 })
    );
    redPost.position.set(1.55, 1.55, -0.55);
    const blkPost = new THREE.Mesh(
      new THREE.CylinderGeometry(0.22, 0.22, 0.25, 16),
      new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.4 })
    );
    blkPost.position.set(1.55, 1.55, 0.55);
    group.add(redPost, blkPost);
  } else if (instance.type === "resistor") {
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.2, 0.2, 1.0, 16),
      new THREE.MeshStandardMaterial({ color: 0xd9c29b, roughness: 0.55 })
    );
    body.rotation.z = Math.PI / 2;
    body.position.y = 0.34;
    body.castShadow = true;
    group.add(body);

    const bands = resistorColorBands(Number(instance.params.ohms ?? 220));
    const bandXs = [-0.32, -0.12, 0.08, 0.32];
    bands.forEach((hex, idx) => {
      const ring = new THREE.Mesh(
        new THREE.CylinderGeometry(0.208, 0.208, 0.1, 16),
        new THREE.MeshStandardMaterial({ color: hex, roughness: 0.4 })
      );
      ring.rotation.z = Math.PI / 2;
      ring.position.set(bandXs[idx]!, 0.34, 0);
      group.add(ring);
    });

    const leadMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.85, roughness: 0.25 });
    const lead = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.7, 8), leadMat);
    lead.rotation.z = Math.PI / 2;
    lead.position.y = 0.34;
    group.add(lead);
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

    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.35, 0.18, 18),
      new THREE.MeshStandardMaterial({ color: 0x1e2025, roughness: 0.6 })
    );
    base.position.y = 0.12;
    group.add(base);

    anim.ledDomeMat = new THREE.MeshStandardMaterial({
      color: hex,
      emissive: hex,
      emissiveIntensity: 0.08,
      transparent: true,
      opacity: 0.88,
      roughness: 0.2,
    });
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.42, 18), anim.ledDomeMat);
    cyl.position.y = 0.42;
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.26, 18, 12, 0, Math.PI * 2, 0, Math.PI / 2), anim.ledDomeMat);
    dome.position.y = 0.63;
    group.add(cyl, dome);

    anim.ledGlowLight = new THREE.PointLight(hex, 0, 3.2);
    anim.ledGlowLight.position.set(0, 0.9, 0);
    group.add(anim.ledGlowLight);
  } else if (instance.type === "servo-sg90") {
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(2.3, 2.2, 1.22),
      new THREE.MeshStandardMaterial({ color: 0x1d4ed8, transparent: true, opacity: 0.88, roughness: 0.35 })
    );
    body.position.y = 1.1;
    body.castShadow = true;
    group.add(body);

    const ear = new THREE.Mesh(
      new THREE.BoxGeometry(3.15, 0.2, 1.22),
      new THREE.MeshStandardMaterial({ color: 0x1e40af, roughness: 0.4 })
    );
    ear.position.y = 1.65;
    group.add(ear);

    const boss = new THREE.Mesh(
      new THREE.CylinderGeometry(0.54, 0.54, 0.4, 18),
      new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.35 })
    );
    boss.position.set(-0.55, 2.35, 0);
    group.add(boss);

    // Animated Servo Horn
    const hornGroup = new THREE.Group();
    hornGroup.position.set(-0.55, 2.62, 0);
    const hornMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.45 });
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.16, 16), hornMat);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.12, 0.28), hornMat);
    arm.position.x = 0.65;
    const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.12, 12), hornMat);
    tip.position.x = 1.35;
    hornGroup.add(hub, arm, tip);
    group.add(hornGroup);
    anim.servoHorn = hornGroup;
  } else if (instance.type === "buzzer") {
    const housing = new THREE.Mesh(
      new THREE.CylinderGeometry(0.68, 0.68, 0.85, 24),
      new THREE.MeshStandardMaterial({ color: 0x14151a, roughness: 0.55 })
    );
    housing.position.y = 0.45;
    housing.castShadow = true;
    group.add(housing);

    const port = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.18, 0.04, 16),
      new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.7, roughness: 0.3 })
    );
    port.position.y = 0.88;
    group.add(port);

    const waveRing = new THREE.Mesh(
      new THREE.RingGeometry(0.75, 0.9, 28),
      new THREE.MeshBasicMaterial({ color: 0x5e6ad2, transparent: true, opacity: 0.0, side: THREE.DoubleSide })
    );
    waveRing.rotation.x = -Math.PI / 2;
    waveRing.position.y = 0.92;
    group.add(waveRing);
    anim.buzzerRing = waveRing;
  } else if (instance.type === "oled-ssd1306") {
    const pcb = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.16, d),
      new THREE.MeshStandardMaterial({ color: 0x132f5c, roughness: 0.5 })
    );
    pcb.position.y = 0.12;
    pcb.castShadow = true;
    group.add(pcb);

    const bezel = new THREE.Mesh(
      new THREE.BoxGeometry(2.55, 0.12, 1.75),
      new THREE.MeshStandardMaterial({ color: 0x050608, roughness: 0.25 })
    );
    bezel.position.set(0, 0.24, 0.25);
    group.add(bezel);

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
        new THREE.PlaneGeometry(2.35, 1.18),
        new THREE.MeshBasicMaterial({ map: anim.oledTex })
      );
      glass.rotation.x = -Math.PI / 2;
      glass.position.set(0, 0.315, 0.25);
      group.add(glass);
    }
  } else if (instance.type === "push-button") {
    const base = new THREE.Mesh(
      new THREE.BoxGeometry(1.1, 0.42, 1.1),
      new THREE.MeshStandardMaterial({ color: 0x262932, roughness: 0.55 })
    );
    base.position.y = 0.24;
    base.castShadow = true;
    group.add(base);

    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.34, 0.32, 20),
      new THREE.MeshStandardMaterial({ color: 0x111216, roughness: 0.4 })
    );
    cap.position.y = 0.56;
    cap.userData = { kind: "part-interactive", partId: instance.id, partType: "push-button" };
    group.add(cap);
    anim.buttonCap = cap;
  } else if (instance.type === "potentiometer") {
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.82, 0.82, 0.55, 24),
      new THREE.MeshStandardMaterial({ color: 0x1e3a8a, roughness: 0.5 })
    );
    body.position.y = 0.32;
    body.castShadow = true;
    group.add(body);

    const knobGroup = new THREE.Group();
    knobGroup.position.set(0, 0.6, 0);
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.42, 0.48, 0.72, 20),
      new THREE.MeshStandardMaterial({ color: 0x18191e, roughness: 0.35 })
    );
    shaft.position.y = 0.36;
    shaft.userData = { kind: "part-interactive", partId: instance.id, partType: "potentiometer" };
    const pointer = new THREE.Mesh(
      new THREE.BoxGeometry(0.08, 0.06, 0.34),
      new THREE.MeshStandardMaterial({ color: 0xf7f8f8, emissive: 0x5e6ad2, emissiveIntensity: 0.2 })
    );
    pointer.position.set(0, 0.74, -0.14);
    knobGroup.add(shaft, pointer);
    group.add(knobGroup);
    anim.potKnob = knobGroup;
  } else if (instance.type === "hc-sr04") {
    const pcb = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.16, d),
      new THREE.MeshStandardMaterial({ color: 0x1e40af, roughness: 0.5 })
    );
    pcb.position.y = 0.12;
    pcb.castShadow = true;
    group.add(pcb);

    const canMat = new THREE.MeshStandardMaterial({ color: 0xd1d5db, metalness: 0.82, roughness: 0.25 });
    const meshMat = new THREE.MeshStandardMaterial({ color: 0x1f2937, roughness: 0.85 });
    for (const sx of [-1.2, 1.2]) {
      const can = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.72, 1.1, 24), canMat);
      can.position.set(sx, 0.74, -0.1);
      const grille = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 0.04, 24), meshMat);
      grille.position.set(sx, 1.3, -0.1);
      group.add(can, grille);
    }
  } else if (instance.type === "dht22") {
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.78, 1.9),
      new THREE.MeshStandardMaterial({ color: 0xeef2f7, roughness: 0.6 })
    );
    body.position.set(0, 0.42, -0.15);
    body.castShadow = true;
    group.add(body);

    const slotMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.8 });
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const slot = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.05, 0.28), slotMat);
        slot.position.set(-0.36 + c * 0.36, 0.82, -0.55 + r * 0.42);
        group.add(slot);
      }
    }
  }

  // Add individual pin meshes for all non-breadboard parts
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
    group,
    pinMeshes,
    breadboardInstanced,
    breadboardPinIds,
    selectionRing,
    faultRing,
    anim,
  };
}

export function updatePartVisual(
  handle: PartMeshHandle,
  instance: PartInstance,
  sim: SimulationSnapshot | null,
  electrical: ElectricalReport,
  timeSec = 0
): void {
  const { anim } = handle;
  const compState = electrical.componentStates[instance.id];

  if (instance.type === "led" && anim.ledDomeMat) {
    if (compState?.burnedOut) {
      anim.ledDomeMat.color.setHex(0x1f1d1c);
      anim.ledDomeMat.emissive.setHex(0x451a03);
      anim.ledDomeMat.emissiveIntensity = 0.25;
      anim.ledDomeMat.opacity = 0.98;
      if (anim.ledGlowLight) anim.ledGlowLight.intensity = 0;
    } else {
      const bright = compState?.brightness ?? 0;
      anim.ledDomeMat.color.setHex(anim.ledBaseColor ?? 0xef4444);
      anim.ledDomeMat.emissive.setHex(anim.ledBaseColor ?? 0xef4444);
      anim.ledDomeMat.emissiveIntensity = 0.08 + bright * 2.4;
      anim.ledDomeMat.opacity = 0.88;
      if (anim.ledGlowLight) anim.ledGlowLight.intensity = bright * 1.8;
    }
  } else if (instance.type === "servo-sg90" && anim.servoHorn) {
    const angle = sim?.servoAngles[instance.id] ?? Number(instance.params.angle ?? 90);
    anim.servoHorn.rotation.y = -((angle - 90) * Math.PI) / 180;
  } else if (instance.type === "buzzer" && anim.buzzerRing) {
    const freq = sim?.buzzerFreqHz[instance.id] ?? 0;
    const mat = anim.buzzerRing.material as THREE.MeshBasicMaterial;
    if (freq > 0) {
      const phase = (timeSec * 4) % 1;
      const scale = 1 + phase * 1.4;
      anim.buzzerRing.scale.set(scale, scale, 1);
      mat.opacity = (1 - phase) * 0.85;
    } else {
      anim.buzzerRing.scale.set(1, 1, 1);
      mat.opacity = 0;
    }
  } else if (instance.type === "oled-ssd1306" && anim.oledCanvas && anim.oledTex) {
    const ctx = anim.oledCanvas.getContext("2d");
    if (ctx) {
      const buf = sim?.oledBuffers[instance.id];
      const powered = compState?.powered ?? false;
      ctx.fillStyle = powered ? "#050b16" : "#030406";
      ctx.fillRect(0, 0, 128, 64);
      if (buf && powered) {
        ctx.fillStyle = "#5eead4";
        for (let y = 0; y < 64; y++) {
          for (let x = 0; x < 128; x++) {
            if (buf[y * 128 + x]) {
              ctx.fillRect(x, y, 1, 1);
            }
          }
        }
      }
      anim.oledTex.needsUpdate = true;
    }
  } else if (instance.type === "push-button" && anim.buttonCap) {
    const pressed = Boolean(sim?.pressedButtons[instance.id]);
    anim.buttonCap.position.y = pressed ? 0.45 : 0.56;
  } else if (instance.type === "potentiometer" && anim.potKnob) {
    const pos = sim?.potPositions[instance.id] ?? Number(instance.params.position ?? 0.5);
    anim.potKnob.rotation.y = -((pos - 0.5) * 270 * Math.PI) / 180;
  } else if (instance.type === "arduino-uno") {
    const bp = electrical.boardPower[instance.id];
    if (anim.boardPwrLedMat) {
      anim.boardPwrLedMat.emissiveIntensity = bp?.powered ? 1.0 : 0.03;
    }
    if (anim.boardUserLedMat) {
      const d13 = sim?.boardPinStates[instance.id]?.["D13"];
      const on = Boolean(bp?.powered && d13 && d13.mode === "OUTPUT" && d13.pwmDuty > 0.1);
      anim.boardUserLedMat.emissiveIntensity = on ? 1.8 : 0.04;
    }
  } else if (instance.type === "esp32-devkit") {
    const bp = electrical.boardPower[instance.id];
    if (anim.boardPwrLedMat) {
      anim.boardPwrLedMat.emissiveIntensity = bp?.powered ? 1.0 : 0.03;
    }
    if (anim.boardUserLedMat) {
      const g2 = sim?.boardPinStates[instance.id]?.["GPIO2"];
      const on = Boolean(bp?.powered && g2 && g2.mode === "OUTPUT" && g2.pwmDuty > 0.1);
      anim.boardUserLedMat.emissiveIntensity = on ? 1.8 : 0.04;
    }
    if (anim.antennaGlowMat) {
      const radio = sim?.radioActivity[instance.id];
      const pulse = 0.65 + 0.35 * Math.sin(timeSec * 6);
      if (radio?.wifiActive && radio?.btActive) {
        anim.antennaGlowMat.emissive.setHex(0x818cf8);
        anim.antennaGlowMat.emissiveIntensity = 1.6 * pulse;
      } else if (radio?.wifiActive) {
        anim.antennaGlowMat.emissive.setHex(0x38bdf8);
        anim.antennaGlowMat.emissiveIntensity = 1.5 * pulse;
      } else if (radio?.btActive) {
        anim.antennaGlowMat.emissive.setHex(0x5e6ad2);
        anim.antennaGlowMat.emissiveIntensity = 1.5 * pulse;
      } else {
        anim.antennaGlowMat.emissiveIntensity = 0;
      }
    }
  } else if (instance.type === "dc-supply" && anim.psuCanvas && anim.psuTex) {
    const v = Number(instance.params.voltage ?? 5);
    const ma = Math.round(compState?.currentMa ?? 0);
    const txt = `${v.toFixed(1)}V|${ma}mA`;
    if (txt !== anim.lastPsuText) {
      anim.lastPsuText = txt;
      const ctx = anim.psuCanvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#060c14";
        ctx.fillRect(0, 0, 256, 128);
        ctx.strokeStyle = "#23252a";
        ctx.lineWidth = 4;
        ctx.strokeRect(4, 4, 248, 120);
        ctx.fillStyle = "#5eead4";
        ctx.font = "bold 44px monospace";
        ctx.fillText(`${v.toFixed(1)} V`, 22, 60);
        ctx.fillStyle = "#8a8f98";
        ctx.font = "24px monospace";
        ctx.fillText(`${ma} mA`, 24, 102);
        anim.psuTex.needsUpdate = true;
      }
    }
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
