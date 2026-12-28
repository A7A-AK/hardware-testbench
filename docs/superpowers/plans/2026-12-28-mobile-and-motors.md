# Mobile Support & Motors / Drivers / Robotic Arm Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add touch-friendly mobile support (`<= 900px`) for loading, testing, and adjusting saved JSON circuits on phones, plus 5 new hardware components (`dc-motor-wheel`, `l298n-driver`, `servo-mg996r`, `pca9685-driver`, `robot-arm-4dof`) and 2 runnable starter presets on branch `feat/mobile-and-motors`.

**Architecture:** Extend the existing React + TypeScript + Three.js architecture directly with zero new dependencies: add 5 catalog parts and an active L298N pass inside the pure-TS DC nodal solver, extend the Arduino transpiler/runtime for `Adafruit_PWMServoDriver` and multi-servo `Servo.h` syntax, add procedural 3D meshes/kinematics in `meshes.ts`, guard multi-touch + proximity pin-picking in `WorkbenchViewport`, and wrap the existing UI panels in a responsive CSS bottom-dock + slide-up sheet below `900px`.

**Tech Stack:** React 19, TypeScript 5.7, Vite 6, Three.js 0.174 + OrbitControls, Bun 1.2 (`bun test`, `bun run build`), Linear dark CSS tokens (`DESIGN.md`).

**Spec:** `docs/superpowers/specs/2026-12-28-mobile-motors-design.md`

## Global Constraints

- Stack: React 19, TypeScript 5.7, Vite 6, raw Three.js (`three` + `OrbitControls`), `bun test`, Linear dark design tokens (`DESIGN.md`), zero new npm dependencies.
- Pure TypeScript core: electrical solver (`solver.ts`), netlist (`netlist.ts`), ERC (`erc.ts`), and sketch runner (`transpiler.ts`, `board-runtime.ts`) must have zero DOM/WebGL coupling and stay testable under `bun test`.
- Backward compatibility: `CircuitProject` `version: 1` JSON schema remains backward-compatible; desktop layout (`> 900px`) remains unchanged.
- Ponytail discipline: reuse existing helpers, panels, and patterns without duplicating desktop panels into separate mobile components.

## Review Focus

1. **L298N missing common GND with MCU:** Driving `IN1`/`IN2` from an Arduino/ESP32 whose `GND` is not wired to L298N `GND` must keep the motor stopped (`0V` across `OUT1–OUT2`) and report `MISSING_GROUND` (pinned in Task 2).
2. **3.3V ESP32 PWM on L298N `ENA`/`ENB` & disabled jumpers:** `analogWrite(ENA, 255)` from a 3.3V ESP32 must produce 100% duty (not `3.3/5.0 = 66%`), and unwired `ENA` with `enaJumper: false` must hold the channel off (pinned in Task 2).
3. **Direct MCU GPIO drive of DC motor:** Wiring `dc-motor-wheel` directly between Arduino Uno `D9` (HIGH) and `GND` must trip `BOARD_CURRENT_LIMIT` (> 40 mA per pin) so users see why the L298N is required (pinned in Task 2).
4. **PCA9685 out-of-range ticks & unpowered arm/driver:** `setPWM()` ticks outside servo range must clamp cleanly to `0..180°`, and commands to an unpowered `pca9685-driver` or `robot-arm-4dof` must leave joint angles unchanged (pinned in Task 3).
5. **Touch pin proximity miss:** Tapping empty space more than `26px` away from any pin on mobile must return `null` instead of snapping a wire to a distant header pin (pinned in Task 6).

---

## File Structure

- `src/types/circuit.ts` — Add 5 new `PartType` literals; add `motorSpeeds` and `armJoints` to `SimulationSnapshot`.
- `src/catalog/parts.ts` — Add 5 catalog entries (`dc-motor-wheel`, `l298n-driver`, `servo-mg996r`, `pca9685-driver`, `robot-arm-4dof`) with pin layouts and ratings.
- `src/electrical/netlist.ts` — Internally bond `GND` and `GND_V` on `pca9685-driver`.
- `src/electrical/solver.ts` — Stamp `dc-motor-wheel` resistance; add L298N active-driver solver stage (outputs, 1.4V drop, PWM duty, 5V regulator, upstream supply current propagation).
- `src/electrical/erc.ts` — Add ERC rules and `componentStates` for all 5 new parts.
- `src/runtime/transpiler.ts` — Support `Adafruit_PWMServoDriver.h`, comma-separated `Servo a, b;`, and `Servo arr[N];`.
- `src/runtime/board-runtime.ts` — Add `createPCA9685()`, `Servo.writeMicroseconds()`/`attached()`, multi-target servo/arm dispatch, and signed `motorSpeeds` calculation.
- `src/viewport/meshes.ts` — Add procedural 3D meshes and frame animations for all 5 parts + pure RPM/servo angle helpers.
- `src/examples/presets.ts` — Add `uno-robot-car` and `uno-robot-arm` presets.
- `src/ui/CatalogRail.tsx` — Dynamic part count placeholder and `"Outputs, Motors & Drivers"` category header.
- `src/ui/SelectionBar.tsx` — L298N `ENA Jumper`, `ENB Jumper`, `5V Reg` toggles.
- `src/ui/MonitorTab.tsx` — Live DC Motors and Servos / Robotic Arms status cards.
- `src/viewport/workbench-viewport.ts` — Multi-touch pointer guard, touch select-then-drag, 26px proximity pin picking helper, 3D `wireStartRing`, `onWireStartChange`, touch hover suppression.
- `index.html`, `src/styles/linear.css`, `src/ui/TopBar.tsx`, `src/ui/App.tsx` — `viewport-fit=cover`, `100dvh`, `touch-action: none`, `@media (max-width: 900px)` compact top bar + overflow menu, bottom dock, reusable slide-up sheet, and `.wire-banner`.

---

### Task 1: Catalog, Types & Netlist for 5 New Parts

**Files:**
- Modify: `src/types/circuit.ts`
- Modify: `src/catalog/parts.ts`
- Modify: `src/electrical/netlist.ts`
- Test: `tests/catalog.test.ts`

**Interfaces:**
- Consumes: existing `PartCatalogEntry`, `PinDef`, `PITCH`, `pinKey`, `buildNetlist`.
- Produces:
  - `PartType` union including `"dc-motor-wheel" | "l298n-driver" | "servo-mg996r" | "pca9685-driver" | "robot-arm-4dof"`.
  - `ArmJointAngles = { base: number; shoulder: number; elbow: number; gripper: number }` and `SimulationSnapshot.motorSpeeds: Record<string, number>`, `SimulationSnapshot.armJoints: Record<string, ArmJointAngles>`.
  - `PART_CATALOG` entries (18 total parts) with exact pin IDs:
    - `dc-motor-wheel`: `M+`, `M-`
    - `l298n-driver`: `VS`, `GND`, `5V`, `ENA`, `IN1`, `IN2`, `IN3`, `IN4`, `ENB`, `OUT1`, `OUT2`, `OUT3`, `OUT4`
    - `servo-mg996r`: `GND`, `VCC`, `SIG`
    - `pca9685-driver`: `GND`, `VCC`, `SCL`, `SDA`, `V+`, `GND_V`, `CH0`, `CH1`, `CH2`, `CH3`, `CH4`, `CH5`
    - `robot-arm-4dof`: `GND`, `VCC`, `BASE`, `SHOULDER`, `ELBOW`, `GRIPPER`

- [ ] **Step 1: Write failing catalog & netlist tests in `tests/catalog.test.ts`**

Update the catalog count assertion from `13` to `18` and add a test asserting:
- All 5 new part types exist in `PART_CATALOG` with exact pin IDs and ratings (`l298n-driver` `VS` min 5V / max 35V, `servo-mg996r` `VCC` min 4.8V / max 7.2V, `pca9685-driver` has `SDA`/`SCL`/`CH0..CH5`/`V+`/`GND_V`, `robot-arm-4dof` has `BASE`/`SHOULDER`/`ELBOW`/`GRIPPER`).
- `parseProject(serializeProject(...))` round-trips a circuit containing all 5 new parts and rejects a wire referencing an unknown pin like `arm1:WRIST`.
- `buildNetlist()` places `pca1:GND` and `pca1:GND_V` on the exact same net.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/catalog.test.ts`
Expected: FAIL (catalog length 13 !== 18, new part types missing).

- [ ] **Step 3: Update `src/types/circuit.ts`, `src/catalog/parts.ts`, and `src/electrical/netlist.ts`**

- In `src/types/circuit.ts`: add the 5 new `PartType` literals, export `ArmJointAngles`, and add `motorSpeeds: Record<string, number>` and `armJoints: Record<string, ArmJointAngles>` to `SimulationSnapshot` (also initialize empty `{}` defaults in `src/runtime/board-runtime.ts` `getSnapshot()` if needed so `tsc` stays green).
- In `src/catalog/parts.ts`: add the 5 `PART_CATALOG` entries using the exact sizes, defaultParams, pin IDs, roles, capabilities, voltage ratings, and `PITCH`-aligned `localPos` coordinates from the spec.
- In `src/electrical/netlist.ts`: extend the internal ground-plane union condition from `if (isBoardType(part.type))` to `if (isBoardType(part.type) || part.type === "pca9685-driver")`.

- [ ] **Step 4: Run tests to verify pass**

Run: `bun test tests/catalog.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/types/circuit.ts src/catalog/parts.ts src/electrical/netlist.ts src/runtime/board-runtime.ts tests/catalog.test.ts
git commit -m "feat: add motor, driver, servo, and 4-DOF arm catalog definitions"
```

---

### Task 2: DC Nodal Solver & ERC for Motors, L298N, MG996R, PCA9685 & 4-DOF Arm

**Files:**
- Modify: `src/electrical/solver.ts`
- Modify: `src/electrical/erc.ts`
- Test: `tests/electrical.test.ts`

**Interfaces:**
- Consumes: 5 new `PartType` definitions and `buildNetlist` from Task 1.
- Produces:
  - `DCSolution.driverCurrentsMa: Map<string, number>` (per-driver total output current mA) and `DCSolution.driverChannelMaxMa: Map<string, number>` (max single-channel current mA on L298N).
  - Real driven voltages on `l298n-driver` `OUT1–OUT4` and `5V` in `pinVoltages` / `netVoltages`, resistive load stamping for `dc-motor-wheel`, upstream `VS` supply load accounting in `supplyCurrentsMa`, and ERC diagnostics + `componentStates` for all 5 new parts.

- [ ] **Step 1: Write failing electrical & ERC tests in `tests/electrical.test.ts`**

Add tests pinning:
1. **Direct GPIO motor over-current (Review Focus #3):** Arduino Uno `D9` (OUTPUT HIGH) -> `dc-motor-wheel:M+` and `M-` -> `Uno:GND1` produces `BOARD_CURRENT_LIMIT` error (`> 40 mA`).
2. **L298N forward, reverse, PWM scaling & 5V regulator:** 9V DC supply -> L298N `VS`/`GND` (common GND with Uno), `dc-motor-wheel` on `OUT1`/`OUT2`:
   - `IN1=HIGH, IN2=LOW`, `ENA` unwired (`enaJumper: true`): `V(OUT1) - V(OUT2) ≈ 7.6V` (`9 - 1.4`), `V(5V) ≈ 5.0V`, motor `currentMa ≈ 253 mA`, DC supply `currentMa >= 250 mA`.
   - `IN1=LOW, IN2=HIGH`, `ENA` driven at `pwmDuty: 0.5`: `V(OUT1) - V(OUT2) ≈ -3.8V`.
   - `IN1=LOW, IN2=LOW`: motor `currentMa === 0`.
3. **L298N ESP32 3.3V PWM & disabled jumper (Review Focus #2):** ESP32 `GPIO25` (`pwmDuty: 1.0`, `3.3V`) wired to `ENA` gives full `Vdrive ≈ 7.6V` (not 66%); unwired `ENA` with `enaJumper: false` holds motor at `0V`.
4. **L298N missing common GND (Review Focus #1):** Uno drives `IN1=HIGH, IN2=LOW` on an L298N powered by a separate 9V DC supply with NO shared GND wire between Uno and L298N -> motor `currentMa === 0` and `diagnostics` includes `MISSING_GROUND`.
5. **MG996R, PCA9685, and 4-DOF Arm ERC:** Powered `servo-mg996r` (`180 mA`), `robot-arm-4dof` (`260 mA`), and `pca9685-driver` report `powered: true` with 0 errors; wiring `pca9685-driver:SDA` to Uno `D2` reports `UNSUPPORTED_PIN_MODE`; wiring `robot-arm-4dof:VCC` to `3.3V` reports `UNDER_VOLTAGE`.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/electrical.test.ts`
Expected: FAIL on all new motor/L298N/PCA9685/arm assertions.

- [ ] **Step 3: Implement solver & ERC updates in `src/electrical/solver.ts` and `src/electrical/erc.ts`**

- In `src/electrical/solver.ts`:
  - Stamp `dc-motor-wheel` in `collectSources()` as a resistor `ohms = Math.max(5, Number(part.params.resistanceOhms ?? 30))` between `M+` and `M-`.
  - Add a helper `collectL298nSources(project, graph, prevPass, options)` run after `pass2` (powered boards & sensors) to produce `VoltageSourceSpec[]` for every powered `l298n-driver` (`vsDiff = V(VS) - V(GND) >= 4.5` in the same ground domain):
    - Onboard `5V` source (`5.0V`) when `reg5vEnabled !== false && vsDiff >= 6.8` and `5V` net isn't externally driven by another power source.
    - Channel A (`ENA/IN1/IN2 -> OUT1/OUT2`) & Channel B (`ENB/IN3/IN4 -> OUT3/OUT4`): check same ground domain as L298N `GND`, read `pwmDuty` from connected board GPIO `OUTPUT` state when wired to a board pin (so 3.3V ESP32 `pwmDuty: 1.0` = 100%), fall back to `V >= 2.0 ? 1 : 0` or jumper param when unwired; apply `Vdrive = Math.max(0, vsDiff - 1.4) * en`; inject `OUT1`/`OUT2` sources for forward/reverse/brake or leave high-Z for coast.
  - Run `finalPass` with the combined sources; aggregate `driverCurrentsMa` and `driverChannelMaxMa` from L298N `OUT1–OUT4` source currents (divide pair sum by 2 since each channel sources through one pin and sinks through the other, or sum positive-side currents `max(I_out1, I_out2)`) and add that load current onto the upstream supply feeding `VS` in `supplyCurrentsMa`.
- In `src/electrical/erc.ts`:
  - Handle `dc-motor-wheel`: compute `vDiff`, `currentMa`, `powered` (`|vDiff| >= 1.2`), `OVER_VOLTAGE` (`|vDiff| > 12.2`), and `MISSING_GROUND` (one pin driven, other floating/isolated).
  - Handle `l298n-driver`: check `VS`/`GND` missing ground, reverse polarity, under-voltage (`< 5.0V`), logic pins in different ground domain (`MISSING_GROUND`), and channel/total over-current (`> 2000 mA` / `> 4000 mA` -> `BOARD_CURRENT_LIMIT` warning); populate `componentStates[part.id]`.
  - Handle `servo-mg996r`, `robot-arm-4dof`, and `pca9685-driver` in the polarized peripheral block (`180 mA` / `260 mA` / `10 mA`), plus I2C `SDA`/`SCL` check and optional `V+` voltage/polarity check on `pca9685-driver`.

- [ ] **Step 4: Run tests to verify pass**

Run: `bun test tests/electrical.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/electrical/solver.ts src/electrical/erc.ts tests/electrical.test.ts
git commit -m "feat: add DC solver and ERC models for motors, L298N, MG996R, PCA9685, and 4-DOF arm"
```

---

### Task 3: Transpiler & Board Runtime for Multi-Servo, PCA9685, DC Motors & 4-DOF Arm

**Files:**
- Modify: `src/runtime/transpiler.ts`
- Modify: `src/runtime/board-runtime.ts`
- Test: `tests/runtime.test.ts`

**Interfaces:**
- Consumes: `SimulationSnapshot.motorSpeeds`, `SimulationSnapshot.armJoints`, `evaluateCircuit` from Tasks 1–2.
- Produces:
  - Transpiler support for `#include <Adafruit_PWMServoDriver.h>`, `Adafruit_PWMServoDriver pwm;` / `pwm(0x40)` / `pwm = Adafruit_PWMServoDriver()`, `Servo a, b, c;`, `Servo arr[N];`.
  - Runtime helpers `mapPulseUsToAngle(us: number): number` and `computeMotorRpm(vDiff: number, maxRpm: number): number` (exported from `board-runtime.ts` or shared helper), live `motorSpeeds` and `armJoints` updates in `SimulationSnapshot`.

- [ ] **Step 1: Write failing transpiler & runtime tests in `tests/runtime.test.ts`**

Add tests pinning:
1. `Servo base, shoulder; Servo joints[2];` transpiles cleanly and drives `servo-mg996r` and `robot-arm-4dof` (`BASE`, `SHOULDER`, `ELBOW`, `GRIPPER`) via both `.write(deg)` and `.writeMicroseconds(1500)` (`-> 90°`).
2. `Adafruit_PWMServoDriver` sketch (`#include <Adafruit_PWMServoDriver.h>`, `pwm.begin()`, `pwm.setPWMFreq(50)`, `pwm.setPWM(0, 0, 307)` ≈ `1500 µs -> 90°`, `pwm.writeMicroseconds(1, 2500)` `-> 180°`) drives a powered `robot-arm-4dof` and `servo-mg996r` wired to `CH0`/`CH1` on a powered `pca9685-driver`.
3. **Out-of-range ticks & unpowered guard (Review Focus #4):** `pwm.setPWM(0, 0, 9999)` clamps cleanly to `180°`, `pwm.setPWM(0, 0, 0)` clamps cleanly to `0°`, and when `pca9685-driver` or `robot-arm-4dof` lacks power (`VCC` disconnected), joint angles remain at defaults.
4. **L298N + DC motor sketch:** Uno driving L298N `IN1=HIGH, IN2=LOW, analogWrite(ENA, 255)` spins `dc-motor-wheel` at positive `motorSpeeds[id] > 150` RPM; reversing `IN1=LOW, IN2=HIGH` spins at negative RPM `< -150`.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/runtime.test.ts`
Expected: FAIL (unsupported `Adafruit_PWMServoDriver`, multi-servo syntax, `armJoints`, `motorSpeeds`).

- [ ] **Step 3: Implement transpiler & runtime updates in `src/runtime/transpiler.ts` and `src/runtime/board-runtime.ts`**

- In `src/runtime/transpiler.ts`:
  - Add `"Adafruit_PWMServoDriver.h"` to `SUPPORTED_HEADERS`.
  - Rewrite `Servo` declarations:
    - `Servo arr[N];` -> `const arr = Array.from({ length: N }, () => __hw.createServo());`
    - `Servo a, b, c;` (and single `Servo a;`) -> individual `const <id> = __hw.createServo();` statements.
  - Rewrite `Adafruit_PWMServoDriver name = Adafruit_PWMServoDriver(...);`, `Adafruit_PWMServoDriver name(...);`, and `Adafruit_PWMServoDriver name;` -> `const name = __hw.createPCA9685(...);`.
- In `src/runtime/board-runtime.ts`:
  - Export `mapPulseUsToAngle(us: number): number` (`500..2500 µs` -> clamped `0..180°`) and `computeMotorRpm(vDiff: number, maxRpm = 200): number` (`|vDiff| < 1.2 ? 0 : Math.max(-2, Math.min(2, vDiff / 6)) * maxRpm`).
  - Track `motorSpeeds: Record<string, number>` and `armJoints: Record<string, ArmJointAngles>`; initialize in `start()` and return copies in `getSnapshot()`.
  - Update `recomputeElectrical()` to compute `motorSpeeds[part.id]` from `electrical.componentStates[part.id].vccVoltage` for every `dc-motor-wheel`.
  - Add helper `applyServoAngleOnNet(netId: string, angle: number)` that updates any powered `servo-sg90` / `servo-mg996r` (`SIG` on `netId`) AND any powered `robot-arm-4dof` joint whose `BASE` / `SHOULDER` / `ELBOW` / `GRIPPER` pin is on `netId`.
  - Update `createServo()` to use `applyServoAngleOnNet`, plus add `writeMicroseconds(us)` and `attached()`.
  - Add `createPCA9685()` (exposed on `__hw`) finding powered `pca9685-driver` parts connected to the board's hardware I2C `SDA`/`SCL` nets, implementing `begin()`, `setPWMFreq(hz)`, `setOscillatorFrequency(hz)`, `setPWM(ch, on, off)`, and `writeMicroseconds(ch, us)` dispatching via `applyServoAngleOnNet` on `CH${ch}`.

- [ ] **Step 4: Run tests to verify pass**

Run: `bun test tests/runtime.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/runtime/transpiler.ts src/runtime/board-runtime.ts tests/runtime.test.ts
git commit -m "feat: add PCA9685, multi-servo, 4-DOF arm, and DC motor runtime support"
```

---

### Task 4: 3D Procedural Meshes & Animations for All 5 New Parts

**Files:**
- Modify: `src/viewport/meshes.ts`
- Test: `tests/viewport-math.test.ts`

**Interfaces:**
- Consumes: `PART_CATALOG` entries from Task 1 and `SimulationSnapshot.motorSpeeds`/`servoAngles`/`armJoints` from Task 3.
- Produces:
  - `buildPartMesh()` and `updatePartVisual()` handlers for `dc-motor-wheel`, `l298n-driver`, `servo-mg996r`, `pca9685-driver`, and `robot-arm-4dof`.
  - Exported pure kinematic helper `computeArmJointRadians(angles: ArmJointAngles)` for testing 4-DOF arm angle mapping cleanly without WebGL.

- [ ] **Step 1: Write failing mesh/kinematic helper tests in `tests/viewport-math.test.ts`**

Add tests asserting:
- `computeArmJointRadians({ base: 90, shoulder: 90, elbow: 90, gripper: 0 })` yields `{ baseYaw: 0, shoulderPitch: 0, elbowPitch: 0, jawAngle: 0 }`.
- Extreme angles (`base: 0`, `base: 180`, `gripper: 180`) produce symmetric opposite yaw (`±π/2`) and positive jaw opening (`> 0`).
- `buildPartMesh` succeeds cleanly for all 5 new part types (`dc-motor-wheel`, `l298n-driver`, `servo-mg996r`, `pca9685-driver`, `robot-arm-4dof`) and exposes a pin mesh for every catalog pin.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/viewport-math.test.ts`
Expected: FAIL (`computeArmJointRadians` not exported; new parts fall through `buildPartMesh`).

- [ ] **Step 3: Implement 3D meshes, animations, and `computeArmJointRadians` in `src/viewport/meshes.ts`**

- Export `computeArmJointRadians(angles: ArmJointAngles)`.
- Extend `PartAnimRefs` with `motorWheel?: THREE.Group`, `l298nPowerLed?: THREE.Mesh`, `pcaPowerLed?: THREE.Mesh`, `armPivots?: { base: THREE.Group; shoulder: THREE.Group; elbow: THREE.Group; jawL: THREE.Group; jawR: THREE.Group; physics: Record<"base" | "shoulder" | "elbow" | "gripper", ServoPhysicsState> }`.
- Update `getPartVisualSignature` in `src/viewport/workbench-viewport.ts` (or keep jumper visibility updated dynamically inside `updatePartVisual` so toggling L298N jumpers doesn't even rebuild geometry — ponytail win!).
- Build clean, recognizable procedural Three.js geometry using existing `SHARED_GEO` / `SHARED_MAT` / `createSilkscreenTexture`:
  - `dc-motor-wheel`: yellow TT rectangular gearbox, brushed rear DC can, brass lugs at `M+`/`M-`, spoked yellow rim + black treaded wheel rotating continuously by `rpm * (2π / 60) * dt`.
  - `l298n-driver`: red 4.3×4.3 PCB, finned black heatsink + L298N IC, two capacitors, blue terminal blocks (`OUT1/2`, `OUT3/4`, `12V/GND/5V`), 6-pin logic header + toggleable yellow jumper caps (`enaJumper`/`enbJumper`), glowing red power LED.
  - `servo-mg996r`: larger matte-black MG996R body + metal collar + dual-arm horn (`340 deg/s` slew).
  - `pca9685-driver`: blue breakout PCB, central IC, green `V+/GND` terminal, silver cap, green power LED, left I2C pins, 6 labeled `CH0–CH5` pins.
  - `robot-arm-4dof`: weighted dark turntable base + front 6-pin header + nested `base` -> `shoulder` -> `elbow` -> dual-jaw `gripper` links animated with `stepServoPhysics(..., 360, dt)`.

- [ ] **Step 4: Run tests to verify pass**

Run: `bun test tests/viewport-math.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/viewport/meshes.ts tests/viewport-math.test.ts
git commit -m "feat: add 3D procedural meshes and animations for motors, drivers, and 4-DOF arm"
```

---

### Task 5: Presets (`uno-robot-car`, `uno-robot-arm`) & Panel Controls (`SelectionBar`, `MonitorTab`, `CatalogRail`)

**Files:**
- Modify: `src/examples/presets.ts`
- Modify: `src/ui/SelectionBar.tsx`
- Modify: `src/ui/MonitorTab.tsx`
- Modify: `src/ui/CatalogRail.tsx`
- Test: `tests/presets.test.ts`

**Interfaces:**
- Consumes: 5 new catalog parts, solver/ERC, runtime, and `SimulationSnapshot.motorSpeeds`/`armJoints` from Tasks 1–3.
- Produces:
  - 6 presets in `PRESETS` including `uno-robot-car` and `uno-robot-arm`.
  - L298N jumper/5V toggles in `SelectionBar`, live motor/servo/arm readouts in `MonitorTab`, dynamic part count in `CatalogRail`.

- [ ] **Step 1: Write failing preset tests in `tests/presets.test.ts`**

Update `PRESETS.length` assertion from `4` to `6`, assert `uno-robot-car` and `uno-robot-arm` serialize cleanly with zero ERC errors, and add runtime tests asserting:
- Running `uno-robot-car` for ~80 ms spins both `motorL` and `motorR` (`motorSpeeds.motorL > 100`, `motorSpeeds.motorR > 100`).
- Running `uno-robot-arm` for ~120 ms updates `armJoints.arm1` away from default/to commanded sketch angles cleanly with zero board errors.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/presets.test.ts`
Expected: FAIL (`PRESETS.length` is 4, new presets missing).

- [ ] **Step 3: Implement presets and UI panel updates**

- In `src/examples/presets.ts`:
  - Add `uno-robot-car` ("2WD Robot Car (L298N)"): Uno + L298N + 2x `dc-motor-wheel` (`motorL`, `motorR`) + 9V DC Supply (`maxCurrentMa: 2000`) with shared GND, `ENA->D5`, `IN1->D7`, `IN2->D8`, `IN3->D9`, `IN4->D10`, `ENB->D6`, `OUT1/2->motorL`, `OUT3/4->motorR`, and a clean demo sketch cycling forward, 50% PWM, spin left, spin right, reverse, and stop.
  - Add `uno-robot-arm` ("4-DOF Robotic Arm (PCA9685)"): Uno + PCA9685 (`SDA->A4`, `SCL->A5`, `VCC->5V`, `GND->GND1`) + 5V DC Supply (`maxCurrentMa: 2000`, `GND` bridged to `Uno:GND2`, `VCC->pca1:V+` & `arm1:VCC`) + `robot-arm-4dof` (`arm1`, `BASE->CH0`, `SHOULDER->CH1`, `ELBOW->CH2`, `GRIPPER->CH3`), and a pick-and-place `Adafruit_PWMServoDriver` demo sketch.
- In `src/ui/SelectionBar.tsx`: add checkboxes for `ENA Jumper`, `ENB Jumper`, and `5V Reg` when `p.type === "l298n-driver"`.
- In `src/ui/MonitorTab.tsx`: add conditional `DC Motors` card (direction badge `FWD`/`REV`/`STOP`, RPM, voltage, mA) and `Servos & Robotic Arms` card (live angles for `servo-sg90`, `servo-mg996r`, and `robot-arm-4dof` joints).
- In `src/ui/CatalogRail.tsx`: change `"Outputs & Passives"` to `"Outputs, Motors & Drivers"` and placeholder to `` `Filter ${CATALOG_LIST.length} parts...` ``.

- [ ] **Step 4: Run tests to verify pass**

Run: `bun test tests/presets.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/examples/presets.ts src/ui/SelectionBar.tsx src/ui/MonitorTab.tsx src/ui/CatalogRail.tsx tests/presets.test.ts
git commit -m "feat: add robot car and 4-DOF arm presets plus motor/driver UI controls"
```

---

### Task 6: Touch-Safe 3D Viewport & Mobile Pin Picking

**Files:**
- Modify: `src/viewport/workbench-viewport.ts`
- Test: `tests/viewport-math.test.ts`

**Interfaces:**
- Consumes: `WorkbenchViewport` and `getPinWorldPos`.
- Produces:
  - Exported pure helper `findNearestPinCandidate<T extends { screenX: number; screenY: number }>(tapX: number, tapY: number, candidates: T[], radiusPx: number): T | null`.
  - Optional callback `onWireStartChange?: (info: { pinKey: string; label: string } | null) => void` on `ViewportCallbacks`.
  - Multi-touch pointer guard (`activePointers`), touch select-then-drag behavior, 26px touch pin proximity fallback, 3D `wireStartRing`, and touch hover suppression.

- [ ] **Step 1: Write failing touch proximity test in `tests/viewport-math.test.ts`**

Add a test pinning Review Focus #5:
- `findNearestPinCandidate(100, 100, [{ id: "a", screenX: 120, screenY: 100 }, { id: "b", screenX: 110, screenY: 105 }], 26)` returns `"b"`.
- `findNearestPinCandidate(100, 100, [{ id: "far", screenX: 140, screenY: 100 }], 26)` returns `null`.

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test tests/viewport-math.test.ts`
Expected: FAIL (`findNearestPinCandidate` not exported).

- [ ] **Step 3: Implement touch-safe viewport & proximity picking in `src/viewport/workbench-viewport.ts`**

- Export `findNearestPinCandidate`.
- Add `onWireStartChange` to `ViewportCallbacks` and `wireStartRing` mesh to `WorkbenchViewport`; show `wireStartRing` at the start pin whenever `wireStartPinKey` is set and emit `onWireStartChange({ pinKey, label })` / `onWireStartChange(null)` on start/cancel/complete.
- Track `activePointers = new Set<number>()` across `pointerdown`, `window` `pointerup`, and `window` `pointercancel`; whenever `activePointers.size >= 2`, cancel active single-finger drag (`draggingPartId`, `draggingPot`, `draggingSonarId`, `activeButtonId`) and re-enable `controls.enabled = true`.
- On `pointerType === "touch"` in `"select"` mode while `!this.running`: tapping an unselected part selects it without starting a drag (so 1-finger drag orbits cleanly); dragging an already-selected part moves it on the grid.
- In `pickPin(isTouch = false)`: if raycast misses and `isTouch` is true, project visible part pins (non-breadboard pins + nearby breadboard pins) to client pixels and use `findNearestPinCandidate(this.pointerClientX, this.pointerClientY, candidates, 26)`.
- Suppress hover tooltip/halo updates when `ev.pointerType === "touch"`.

- [ ] **Step 4: Run tests to verify pass**

Run: `bun test tests/viewport-math.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/viewport/workbench-viewport.ts tests/viewport-math.test.ts
git commit -m "feat: add multi-touch guard, touch proximity pin picking, and wire-start banner hook"
```

---

### Task 7: Responsive Mobile Shell, Compact TopBar, Bottom Dock & Slide-Up Sheet

**Files:**
- Modify: `index.html`
- Modify: `src/styles/linear.css`
- Modify: `src/ui/TopBar.tsx`
- Modify: `src/ui/App.tsx`

**Interfaces:**
- Consumes: `onWireStartChange` from Task 6 and existing `CatalogRail`, `SelectionBar`, `CodeTab`, `ElectricalTab`, `MonitorTab`, `WirelessTab`.
- Produces: Full responsive mobile layout (`<= 900px`) reusing all existing panels inside a slide-up bottom sheet, compact top bar with overflow JSON/mode menu, floating `.wire-banner`, and bottom dock.

- [ ] **Step 1: Update `index.html` viewport meta**

Set `<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />`.

- [ ] **Step 2: Update `src/ui/TopBar.tsx` with mobile overflow menu**

Keep desktop controls identical (`> 900px`); add a compact overflow toggle button (`⋯`) shown only on `<= 900px` that toggles a `.mobile-menu-popover` containing `Load JSON`, `Save JSON`, `Fit View`, `Select / Move` vs `Wire`, and the wire color swatches (reusing the exact same callbacks and hidden `<input type="file">`). Close the popover automatically after triggering an action.

- [ ] **Step 3: Update `src/ui/App.tsx` with mobile sheet state, bottom dock, and wire banner**

- Track `isMobile` via `window.matchMedia("(max-width: 900px)")` listener, `mobileSheet: null | "parts" | "inspector"`, `mobileSheetExpanded: boolean`, and `wireStartInfo: { pinKey: string; label: string } | null` (fed by `onWireStartChange` from `WorkbenchViewport`).
- On desktop (`!isMobile`): render the exact existing `CatalogRail` + `viewport-stage` + `inspector-drawer`.
- On mobile (`isMobile`):
  - Render `.viewport-stage` full-bleed, with `.wire-banner` at top whenever `mode === "wire"` (showing start pin or prompt, wire color swatches, and `Cancel` / `Done` button).
  - Hide `.selection-bar` while `mobileSheet !== null`.
  - Render `.mobile-dock` at the bottom (`Parts`, `Wire`, `Code`, `Electrical` with error/warn status dot, `Monitor`).
  - When `mobileSheet !== null`, render `.mobile-sheet-backdrop` + `.mobile-sheet` (with header title/tabs, expand/shrink button `52dvh <-> 82dvh`, and close `✕` button) mounting the existing `CatalogRail` or Inspector tabs (`Code`, `Electrical`, `Monitor`, `Wireless`).
  - Auto-close `mobileSheet` when adding a part (`handleAddPart`) or focusing a diagnostic (`handleFocusDiagnostic`); auto-open `mobileSheet = "inspector"` + `activeTab = "code"` on sketch error in `handleToggleRun`; trigger `viewportRef.current?.resize()` when `isMobile` changes.

- [ ] **Step 4: Add responsive styles in `src/styles/linear.css`**

- Add `height: 100dvh` with `100%` fallback on `html, body, #root, .workbench-shell`.
- Add `touch-action: none; user-select: none; -webkit-user-select: none;` on `.viewport-canvas-host` and `.viewport-canvas-host canvas`.
- Style `.wire-banner`, `.mobile-menu-trigger`, `.mobile-menu-popover`, `.mobile-dock`, `.mobile-sheet-backdrop`, `.mobile-sheet`, and `@media (max-width: 900px)` overrides (48px top bar, safe-area padding, `>= 36px` touch targets, full-width toast above dock, compact selection bar, hide desktop `.fps-badge` below `600px`).

- [ ] **Step 5: Verify full test suite and production TypeScript + Vite build**

Run: `bun test; bun run build`
Expected: All tests PASS, `tsc --noEmit` exits 0, `vite build` succeeds cleanly.

- [ ] **Step 6: Commit**

```bash
git add index.html src/styles/linear.css src/ui/TopBar.tsx src/ui/App.tsx
git commit -m "feat: add responsive mobile layout, overflow menu, bottom dock, and slide-up sheet"
```
