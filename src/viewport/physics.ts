export interface SpringState {
  value: number;
  velocity: number;
}

export interface ServoPhysicsState {
  angle: number;
  velocity: number;
}

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/**
 * Semi-implicit Euler damped harmonic spring integrator with dt clamping
 * so backgrounded tabs never cause numerical blowup.
 */
export function stepSpring(
  state: SpringState,
  target: number,
  stiffness: number,
  damping: number,
  dt: number
): number {
  const safeDt = Math.min(Math.max(dt, 0), 0.05);
  if (safeDt === 0) return state.value;
  const substeps = safeDt > 0.02 ? 2 : 1;
  const h = safeDt / substeps;
  for (let i = 0; i < substeps; i++) {
    const force = (target - state.value) * stiffness - state.velocity * damping;
    state.velocity += force * h;
    state.value += state.velocity * h;
  }
  if (Math.abs(target - state.value) < 1e-4 && Math.abs(state.velocity) < 1e-4) {
    state.value = target;
    state.velocity = 0;
  }
  return state.value;
}

/**
 * Angular velocity + damped torque model for SG90 micro servo (datasheet ~500 deg/s).
 * Accelerates smoothly up to maxDegPerSec and brakes into target angle with crisp settle.
 */
export function stepServoPhysics(
  state: ServoPhysicsState,
  targetDeg: number,
  maxDegPerSec = 500,
  dt = 1 / 60
): number {
  const safeDt = Math.min(Math.max(dt, 0), 0.05);
  const clampedTarget = Math.max(0, Math.min(180, targetDeg));
  const err = clampedTarget - state.angle;
  if (Math.abs(err) < 0.08 && Math.abs(state.velocity) < 0.5) {
    state.angle = clampedTarget;
    state.velocity = 0;
    return state.angle;
  }

  // Desired velocity proportional to remaining error, clamped to servo motor slew rate
  const desiredVel = Math.max(-maxDegPerSec, Math.min(maxDegPerSec, err * 16));
  const accel = (desiredVel - state.velocity) * 26;
  state.velocity += accel * safeDt;
  state.velocity = Math.max(-maxDegPerSec, Math.min(maxDegPerSec, state.velocity));
  state.angle = Math.max(0, Math.min(180, state.angle + state.velocity * safeDt));
  return state.angle;
}

/**
 * Shortest-arc angular difference in degrees (-180..180) for smooth 90-degree part rotation.
 */
export function shortestAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}

/**
 * Computes a physically realistic jumper wire path with vertical pin departure/entry
 * (clearing DuPont connector boots), parabolic gravity sag, and optional lateral spring sway.
 */
export function computeCatenaryPoints(
  start: Vec3Like,
  end: Vec3Like,
  archHeight: number,
  swayOffset: Vec3Like = { x: 0, y: 0, z: 0 },
  segments = 24
): Vec3Like[] {
  const pts: Vec3Like[] = [];
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const span = Math.hypot(dx, dz);
  const rise = Math.max(0.55, archHeight);
  // Subtle natural gravity droop in the middle of long spans
  const sag = Math.min(0.45, span * 0.032);

  // Control points: start -> vertical lift above pin A -> apex with sway/sag -> vertical lift above pin B -> end
  const c0 = start;
  const c1: Vec3Like = {
    x: start.x + dx * 0.08,
    y: start.y + rise * 0.85,
    z: start.z + dz * 0.08,
  };
  const c2: Vec3Like = {
    x: (start.x + end.x) * 0.5,
    y: Math.max(start.y, end.y) + rise - sag,
    z: (start.z + end.z) * 0.5,
  };
  const c3: Vec3Like = {
    x: end.x - dx * 0.08,
    y: end.y + rise * 0.85,
    z: end.z - dz * 0.08,
  };
  const c4 = end;

  // Evaluate smooth quartic Bezier curve + first-harmonic sin(pi*t) lateral sway
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    const u = 1 - t;
    const b0 = u * u * u * u;
    const b1 = 4 * u * u * u * t;
    const b2 = 6 * u * u * t * t;
    const b3 = 4 * u * t * t * t;
    const b4 = t * t * t * t;
    const sway = Math.sin(Math.PI * t);
    pts.push({
      x: b0 * c0.x + b1 * c1.x + b2 * c2.x + b3 * c3.x + b4 * c4.x + swayOffset.x * sway,
      y: b0 * c0.y + b1 * c1.y + b2 * c2.y + b3 * c3.y + b4 * c4.y + swayOffset.y * sway,
      z: b0 * c0.z + b1 * c1.z + b2 * c2.z + b3 * c3.z + b4 * c4.z + swayOffset.z * sway,
    });
  }

  return pts;
}
