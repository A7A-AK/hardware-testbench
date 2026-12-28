# Mobile Support & Motors / Drivers / Robotic Arm Design

## Intent and why

Extend `bench3d` on a dedicated feature branch (`feat/mobile-and-motors`) for two user goals:

1. **Mobile support:** Load saved JSON circuit configurations exported from PC on a phone or narrow tablet, run and interact with them in 3D, and make quick adjustments (tweak parameters, add/move/rotate/delete parts, rewire pins, edit sketches, inspect electrical faults and serial logs).
2. **Motors, motor drivers, and robotic arm servos:** Build and test Arduino/ESP32 robot car sketches using geared DC wheel motors with L298N H-bridge drivers, and robotic arm sketches using both individual servos/drivers (MG996R + PCA9685) and an articulated 4-DOF 3D robotic arm.

## Goals, non-goals, and anti-goals

### Goals

1. **Responsive mobile layout (`<= 900px`):** Full-screen 3D workbench (`100dvh`, safe-area aware) with a compact top bar (preset selector, Run/Stop, fault status pill, overflow menu for Load/Save JSON, Fit View, mode/wire colors) and a bottom dock opening a single slide-up bottom sheet that reuses the existing `CatalogRail` and `Inspector` tabs (`Code`, `Electrical`, `Monitor`, `Wireless`).
2. **Touch-safe 3D workbench:** Two-finger pinch/pan gestures always route cleanly to `OrbitControls` without dragging parts; touch pin picking uses a screen-space proximity fallback (`26px`) so small headers are easy to tap; tap-to-wire displays a live start-pin banner with Cancel since mobile has no hover preview; hover tooltips stay suppressed on touch.
3. **Geared DC Motor + Wheel (`dc-motor-wheel`):** 2-pin (`M+`, `M-`) yellow TT gearmotor with spinning rubber wheel/tire whose direction and RPM track `V(M+) - V(M-)`, modeled as a realistic ~30 Ω DC load (~200 mA at 6V) so driving it directly from an MCU GPIO pin triggers `BOARD_CURRENT_LIMIT`.
4. **L298N Dual H-Bridge Motor Driver (`l298n-driver`):** Solved directly inside the DC nodal solver so `OUT1–OUT4` carry real driven voltages (with ~1.4V BJT drop, `ENA`/`ENB` PWM speed scaling, optional default `ENA`/`ENB` jumpers when unwired, onboard 5V regulator output when `VS >= 6.8V`, and full ERC diagnostics including common-ground checks).
5. **Robotic arm servos & driver:**
   - **MG996R Metal-Gear Servo (`servo-mg996r`):** High-torque standard servo (`4.8V–7.2V`, ~180 mA nominal, larger 3D mesh, works with `Servo.h` and `PCA9685`).
   - **PCA9685 I2C PWM Servo Driver (`pca9685-driver`):** I2C header (`GND`, `VCC`, `SCL`, `SDA`), servo rail (`V+`, `GND_V` internally tied to `GND`), and 6 roomy PWM channels (`CH0–CH5`), supporting `Adafruit_PWMServoDriver` (`begin`, `setPWMFreq`, `setPWM`, `writeMicroseconds`).
   - **4-DOF Articulated Robotic Arm (`robot-arm-4dof`):** 6-pin bench assembly (`GND`, `VCC`, `BASE`, `SHOULDER`, `ELBOW`, `GRIPPER`) with hierarchical 3D base yaw, shoulder pitch, elbow pitch, and dual-jaw gripper animated smoothly from either direct `Servo.h` pins or `PCA9685` channels.
6. **Multi-servo sketch support & starter presets:** Extend `Servo.h` transpilation/runtime to handle comma-separated `Servo a, b;` declarations, `Servo joints[N];` arrays, `writeMicroseconds()`, and `attached()`. Add two runnable starter presets: **2WD Robot Car (L298N)** and **4-DOF Robotic Arm (PCA9685)**.

### Non-goals

- Native mobile app wrapper (Capacitor/PWA offline install) or custom virtual D-pad/gamepad overlay.
- Motor back-EMF, inductive flyback spikes, mechanical stall torque, or full wheel traction physics on the workbench floor.
- Exposing all 16×3 (48) physical header pins on the PCA9685 (6 signal channels `CH0–CH5` cover up to 6-DOF arms while keeping 3D/touch wiring clean).
- Stepper motors, relays, or MOSFETs (outside the requested robot car + robotic arm scope).

### Anti-goals

- Duplicating desktop React panels into separate mobile components (violates ponytail simplicity and causes desktop/mobile drift).
- Breaking desktop layout (`> 900px`) or existing JSON project compatibility (`version: 1` schema remains backward-compatible).
- Faking L298N outputs only in the sketch runner without real DC voltages and ERC fault checks.

## Constraints

- Same stack and conventions: React 19, TypeScript 5.7, Vite 6, raw Three.js (`three` + `OrbitControls`), `bun test`, Linear dark design tokens (`DESIGN.md`), zero new npm dependencies.
- Keep electrical solver, netlist, ERC, and sketch runner pure TypeScript modules tested under `bun test` with no DOM/WebGL coupling.
- Ponytail discipline: reuse existing helpers, panels, and patterns; keep every change minimal and complete with unit tests.

## Approaches considered

1. **Approach 1 — Responsive Shared UI + Solver-Backed Drivers (Chosen):** Add `@media (max-width: 900px)` rules in `linear.css`, a compact top bar + bottom dock/sheet in `App.tsx` reusing all existing panels, touch pointer guards + proximity pin picking in `workbench-viewport.ts`, solver-level L298N pass in `solver.ts`, and 5 new catalog parts (`dc-motor-wheel`, `l298n-driver`, `servo-mg996r`, `pca9685-driver`, `robot-arm-4dof`). Trade-off: smallest diff, real electrical voltages/ERC on L298N outputs, and roomy 6-channel PCA9685 headers for mobile tapping.
2. **Approach 2 — Runtime-Only Drivers + Separate Mobile Views (Rejected):** Separate mobile React views duplicate state and diverge over time; runtime-only L298N skips live output pin voltages and output short-circuit detection.
3. **Approach 3 — Full 16-Channel PCA9685 + Electromechanical Extras (Rejected):** 48 tiny pins on PCA9685 are impractical on touch screens, and back-EMF/gamepad features exceed what is needed to test car and arm sketches.

## Detailed Design

### 1. Mobile Support (`index.html`, `src/styles/linear.css`, `src/ui/TopBar.tsx`, `src/ui/App.tsx`, `src/viewport/workbench-viewport.ts`)

#### Viewport & Responsive Layout
- `index.html`: set `<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />`.
- `src/styles/linear.css`:
  - Use `height: 100%; height: 100dvh;` on `html, body, #root, .workbench-shell`.
  - Set `touch-action: none; user-select: none; -webkit-user-select: none;` on `.viewport-canvas-host` and its canvas.
  - Desktop (`> 900px`): unchanged.
  - Mobile (`@media (max-width: 900px)`):
    - `.top-bar`: `height: 48px`, padding `0 10px`, `padding-top: env(safe-area-inset-top)`. Shows brand dot, flexible preset `<select>`, fault status pill (compact dot + number), `Run/Stop` button, and `⋯` overflow menu button.
    - Overflow popover (`.mobile-menu-popover`): dropdown anchored top-right with `Load JSON`, `Save JSON`, `Fit View`, `Select / Move` vs `Wire` toggle, and wire color swatches.
    - Hide desktop `.catalog-rail` and `.inspector-drawer` from inline flex flow; instead mount them inside `.mobile-sheet` when an active sheet (`"parts" | "code" | "electrical" | "monitor" | "wireless"`) is open.
    - `.mobile-dock`: fixed/flex bottom bar (`height: 52px`, `padding-bottom: env(safe-area-inset-bottom)`) with 5 buttons: `Parts`, `Wire` (toggles `mode` between `"wire"` and `"select"`), `Code`, `Electrical` (with error/warning status dot), and `Monitor`. Inside the Inspector sheet, all 4 tabs (`Code`, `Electrical`, `Monitor`, `Wireless`) remain switchable.
    - `.mobile-sheet`: slide-up drawer anchored above `.mobile-dock` (`height: 52dvh`, expandable via a header toggle button to `82dvh`, with close `✕` button and semi-transparent backdrop click to dismiss).
    - Adding a part from `CatalogRail` on mobile closes the sheet and selects the new part. Focusing a diagnostic in `ElectricalTab` on mobile closes the sheet so the user sees the 3D fault camera move. A sketch error on `Run` opens the `code` sheet.
    - `.selection-bar`: positioned cleanly at `bottom: 10px; left: 8px; right: 8px;` inside `.viewport-stage`, wrapping cleanly with `min-height: 34px` touch buttons; hidden while `.mobile-sheet` is open so it never collides.
    - `.fps-badge`: compact / hidden below `600px` to reduce viewport clutter.
    - `.wire-banner`: floating pill at top-center of `.viewport-stage` whenever `mode === "wire"` (showing either `"Tap a pin to start wire"` or `"Wiring from <Part>:<Pin> — tap target pin"` plus a `Cancel` button and quick wire color swatches when on mobile).

#### Touch-Safe 3D Interactions (`WorkbenchViewport`)
- Track active pointer IDs in `activePointers = new Set<number>()`:
  - Add `ev.pointerId` on `pointerdown`; remove on `pointerup` and `pointercancel` (listen to `window` `pointercancel` alongside `pointerup`).
  - Whenever `activePointers.size >= 2`, immediately cancel any in-progress single-finger drag (`draggingPartId`, `draggingPot`, `draggingSonarId`, `activeButtonId`) and re-enable `OrbitControls` so two-finger pinch/zoom/pan always works seamlessly.
- Touch vs mouse selection/drag behavior (Builder call):
  - During `running === true`: tapping/dragging interactive 3D controls (push button, potentiometer shaft, sonar target, PSU toggle, board reset) activates immediately on first touch, just like desktop.
  - During `running === false` in `"select"` mode: on `pointerType === "touch"`, tapping an unselected part selects it without immediately dragging (so single-finger dragging anywhere on unselected bench space or parts orbits smoothly); dragging an **already-selected** part moves it on the grid. On desktop (`mouse`/`pen`), immediate click-and-drag works identically to today.
- Touch pin picking:
  - In `pickPin(isTouch?: boolean)`: try standard raycast first; if it misses and `isTouch` is true, project all non-breadboard pin world positions (plus breadboard pins if near camera) to client pixel coordinates and return the closest pin within `26px` of the tap point.
- Wire start indicator:
  - Add `wireStartRing` mesh in 3D positioned over `wireStartPinKey` while wiring, and notify React via `onWireStartChange?: (info: { pinKey: string; label: string } | null) => void` so the floating `.wire-banner` shows the active start pin + `Cancel` button on both desktop and mobile.
- Suppress `hoverDirty` / `onHoverPin` updates when `ev.pointerType === "touch"`.

---

### 2. New Components (Catalog grows from 13 to 18 parts)

All 5 new parts use category `"outputs"` (group header updated in `CatalogRail` to `"Outputs, Motors & Drivers"`, search placeholder updated to dynamic `Filter ${CATALOG_LIST.length} parts...`).

#### A. TT Geared DC Motor + Wheel (`dc-motor-wheel`)
- **Size:** `[70, 65, 36]` mm (gearbox + rear DC can + mounted 65 mm yellow/black wheel).
- **Default params:** `{ resistanceOhms: 30, maxRpm: 200 }`.
- **Pins (2):**
  - `M+` (`passive`, `localPos: [-1.85, 0.32, -0.22]`)
  - `M-` (`passive`, `localPos: [-1.85, 0.32, 0.22]`)
- **Electrical (`solver.ts`, `erc.ts`):**
  - Stamps as a resistor `ohms = Math.max(5, Number(part.params.resistanceOhms ?? 30))` between `M+` and `M-` in `collectSources()`.
  - Direct connection to Arduino Uno / ESP32 GPIO (`5V / 30Ω = 167 mA` or `3.3V / 30Ω = 110 mA`) automatically triggers the existing per-GPIO `BOARD_CURRENT_LIMIT` (> 40 mA) error!
  - In `erc.ts`: compute `vDiff = V(M+) - V(M-)` when both pins share a ground domain; `currentMa = (|vDiff| / ohms) * 1000`; `powered = |vDiff| >= 1.2`; `OVER_VOLTAGE` error if `|vDiff| > 12.2`; `MISSING_GROUND` warning if one terminal is driven (`|v| > 0.5V`) while the other is floating or in a different ground domain.
  - Signed RPM: `|vDiff| < 1.2 ? 0 : clamp(vDiff / 6.0, -2, 2) * maxRpm`. Exposed on `SimulationSnapshot.motorSpeeds[partId]`.
- **3D Visual (`meshes.ts`):**
  - Yellow rectangular TT plastic gearbox, white output axle, brushed silver cylindrical rear DC motor can with brass `M+`/`M-` tabs, and a 65 mm spoked yellow rim with black rubber treaded wheel rotating continuously around the axle at angular speed `rpm * (2π / 60) * dt`.

#### B. L298N Dual H-Bridge Motor Driver (`l298n-driver`)
- **Size:** `[43, 27, 43]` mm.
- **Default params:** `{ enaJumper: true, enbJumper: true, reg5vEnabled: true }`.
- **Pins (13):**
  - Power terminal (front edge, z = +1.95):
    - `VS` (`power`, `power-in`, `minVoltage: 5.0`, `maxVoltage: 35.0`, `nominalVoltage: 9.0`, label `"12V (VS)"`)
    - `GND` (`ground`, `gnd`, `nominalVoltage: 0`, label `"GND"`)
    - `5V` (`power`, `power-out`, `nominalVoltage: 5.0`, `maxVoltage: 5.5`, label `"5V"`)
  - Logic header (front-right, z = +1.95): `ENA`, `IN1`, `IN2`, `IN3`, `IN4`, `ENB` (`signal`, `digital`, `maxVoltage: 5.5`).
  - Channel A outputs (left edge, x = -1.95): `OUT1`, `OUT2` (`signal`, `passive`, `maxVoltage: 35.0`).
  - Channel B outputs (right edge, x = +1.95): `OUT3`, `OUT4` (`signal`, `passive`, `maxVoltage: 35.0`).
- **Electrical (`solver.ts`, `erc.ts`):**
  - Evaluated in an active-driver solver stage (after board/VIN/sensor evaluation, before the final solve pass):
    1. Determine if powered: `VS` and `GND` share a ground domain with `vsDiff = V(VS) - V(GND) >= 4.5`.
    2. Onboard 5V regulator: if `reg5vEnabled !== false` and `vsDiff >= 6.8`, inject a `5.0V` power source on `5V` referenced to `GND` (unless `5V` is already driven externally).
    3. For Channel A (`ENA, IN1, IN2 -> OUT1, OUT2`) and Channel B (`ENB, IN3, IN4 -> OUT3, OUT4`):
       - Read `INx` relative to L298N `GND` (must share the same ground domain). Logic HIGH threshold `>= 2.0V` (works for both 3.3V ESP32 and 5V Uno).
       - Enable duty `en`:
         - If `ENx` net has only 1 pin (unwired): `en = jumperParam ? 1.0 : 0.0`.
         - Else if `ENx` shares a ground domain with L298N `GND`: if connected to a board GPIO currently in `OUTPUT` mode in `options.boardPinStates`, read its exact `pwmDuty` (so `analogWrite(ENA, 255)` is 1.0 on both 3.3V ESP32 and 5V Uno); otherwise compute `V(ENx) >= 2.0 ? 1.0 : 0.0`.
         - Else (different ground domain): `en = 0`.
       - Effective output voltage `Vdrive = Math.max(0, vsDiff - 1.4) * en` (models realistic ~1.4V L298N BJT saturation drop).
       - Truth table:
         - `IN1=H, IN2=L, en > 0.02`: inject `OUT1 = Vdrive`, `OUT2 = 0` (referenced to `GND`).
         - `IN1=L, IN2=H, en > 0.02`: inject `OUT1 = 0`, `OUT2 = Vdrive` (referenced to `GND`).
         - `IN1=H, IN2=H, en > 0.02`: active brake (`OUT1 = 0`, `OUT2 = 0` referenced to `GND`).
         - Otherwise: coast (no sources injected).
    4. Track total output current sourced across `OUT1–OUT4` (`driverCurrentsMa`); add it to the upstream `VS` supply's `supplyCurrentsMa` so the DC Power Supply CC meter reflects real motor draw!
  - ERC (`erc.ts`):
    - `MISSING_GROUND` if `VS` is powered without common `GND`, OR if any logic pin (`ENA/IN1–IN4/ENB`) connects to a powered board in a different ground domain.
    - `REVERSE_POLARITY` if `V(VS) < V(GND) - 0.5`.
    - `UNDER_VOLTAGE` if `0.5 < vsDiff < 5.0`.
    - `OVER_VOLTAGE` if `vsDiff > 35.0` or any logic pin `> 5.5V`.
    - `BOARD_CURRENT_LIMIT` warning if any channel draws `> 2000 mA` or total driver output `> 4000 mA`.
- **3D Visual (`meshes.ts`):**
  - Red 43×43 mm PCB, tall black finned aluminum heatsink, Multiwatt-15 L298N IC package, two cylindrical filter capacitors, blue 2-pin `OUT1/2` & `OUT3/4` screw terminals, blue 3-pin `12V/GND/5V` terminal, black 6-pin logic header with removable yellow/black jumper caps reflecting `enaJumper`/`enbJumper`, and a red SMD power LED that glows when powered.
- **SelectionBar:** Toggles for `ENA Jumper`, `ENB Jumper`, `5V Reg`.

#### C. MG996R Metal-Gear Servo (`servo-mg996r`)
- **Size:** `[40.7, 38.0, 19.7]` mm.
- **Default params:** `{ angle: 90 }`.
- **Pins (3):** `GND` (`ground`), `VCC` (`power-in`, `minVoltage: 4.8`, `maxVoltage: 7.2`, `nominalVoltage: 6.0`), `SIG` (`signal`, `digital`, `maxVoltage: 6.0`).
- **Electrical & Runtime:** Same power/polarity/under-voltage ERC as `servo-sg90` with `180 mA` nominal draw. Driven by both `Servo.h` and `PCA9685` into `SimulationSnapshot.servoAngles`.
- **3D Visual:** Larger matte-black servo casing with mounting ears, aluminum center gear collar, dual-arm silver/black horn, slew rate `340 deg/s`.

#### D. PCA9685 16-Channel I2C PWM Servo Driver (`pca9685-driver`)
- **Size:** `[62.0, 12.0, 25.0]` mm.
- **Default params:** `{ address: 64 }` (`0x40`).
- **Pins (12):**
  - Left I2C header: `GND`, `VCC` (`3.0V–5.5V`, `nominalVoltage: 5.0`), `SCL` (`i2c-scl`), `SDA` (`i2c-sda`).
  - Top screw terminal: `V+` (`power-in`, `minVoltage: 4.8`, `maxVoltage: 6.5`, `nominalVoltage: 5.0`), `GND_V` (`ground`, internally bridged to `GND` inside `netlist.ts`).
  - Bottom PWM channel headers (6 roomy pins): `CH0`, `CH1`, `CH2`, `CH3`, `CH4`, `CH5` (`signal`, `digital`, `maxVoltage: 6.0`).
- **Electrical & ERC:**
  - `GND` and `GND_V` are internally joined in `buildNetlist()`.
  - Checks `VCC`/`GND` power, polarity, under-voltage, and hardware I2C `SDA`/`SCL` pin capability (same rules as `oled-ssd1306`).
  - If `V+` is wired, checks `V+` polarity and voltage bounds (`4.8V–6.5V`).
- **Runtime & Transpiler (`transpiler.ts`, `board-runtime.ts`):**
  - Add `"Adafruit_PWMServoDriver.h"` to `SUPPORTED_HEADERS`.
  - Rewrite `Adafruit_PWMServoDriver name;` / `Adafruit_PWMServoDriver name(addr);` / `Adafruit_PWMServoDriver name = Adafruit_PWMServoDriver(...);` to `const name = __hw.createPCA9685(...);`.
  - `createPCA9685()` provides:
    - `begin()`
    - `setPWMFreq(hz)` (default `50`)
    - `setOscillatorFrequency(hz)` (no-op)
    - `setPWM(ch, on, off)`: computes `pulseUs = ((off - on) / 4096) * (1_000_000 / pwmFreq)`, converts `500..2500 µs` linearly to `0..180°` (clamped), and updates any powered `servo-sg90`, `servo-mg996r`, or `robot-arm-4dof` joint pin wired to `CH{ch}` on powered PCA9685 boards connected to the MCU's I2C `SDA`/`SCL`.
    - `writeMicroseconds(ch, us)`: converts `500..2500 µs` to `0..180°` and drives connected servos/arm joints on `CH{ch}`.
- **3D Visual:** Classic blue breakout PCB with central black PCA9685 IC, green 2-pin `V+/GND` terminal block, silver electrolytic capacitor, green power LED, left 4-pin I2C header, and 6 clearly labeled `CH0–CH5` signal pins.

#### E. 4-DOF Articulated Robotic Arm (`robot-arm-4dof`)
- **Size:** `[56, 130, 56]` mm.
- **Default params:** `{ base: 90, shoulder: 90, elbow: 90, gripper: 45 }`.
- **Pins (6):**
  - `GND` (`ground`)
  - `VCC` (`power-in`, `minVoltage: 4.8`, `maxVoltage: 6.5`, `nominalVoltage: 5.0`)
  - `BASE`, `SHOULDER`, `ELBOW`, `GRIPPER` (`signal`, `digital`, `maxVoltage: 6.0`).
- **Electrical & Runtime:**
  - Powered when `VCC` and `GND` share a ground domain with `V(VCC) - V(GND) >= 3.3` (warns under-voltage `< 4.8V`), nominal draw `260 mA`.
  - `SimulationSnapshot.armJoints: Record<string, { base: number; shoulder: number; elbow: number; gripper: number }>`.
  - Driven identically by either direct `Servo.h` pins wired to `BASE`/`SHOULDER`/`ELBOW`/`GRIPPER` OR `PCA9685` channels wired to those pins!
- **3D Visual (`meshes.ts`):**
  - Dark-slate weighted base with front 6-pin labeled header (`GND VCC BASE SHLD ELBW GRIP`).
  - Hierarchical nested groups:
    - `basePivot` (Y-axis rotation: `-(base - 90)°`)
    - → `shoulderPivot` (Z-axis pitch: `((shoulder - 90) * 0.7)°`, dual side-bracket lower arm link + servo drum)
    - → `elbowPivot` (Z-axis pitch: `((elbow - 90) * 0.8)°`, upper forearm link + servo drum)
    - → `gripperLeft` & `gripperRight` jaws (open/close symmetrically from `0°` closed to `180°` open).
  - Each joint interpolates smoothly with `stepServoPhysics` (`360 deg/s`).

#### F. Multi-Servo `Servo.h` Improvements & Monitor Readouts
- `transpiler.ts`:
  - Support comma-separated declarations: `Servo base, shoulder, elbow, gripper;` → individual `const <name> = __hw.createServo();` statements.
  - Support arrays: `Servo joints[4];` → `const joints = Array.from({ length: 4 }, () => __hw.createServo());`.
- `board-runtime.ts`:
  - `createServo()` adds `writeMicroseconds(us)` (maps `500..2500 µs` → `0..180°`) and `attached()` boolean.
  - `write()` dispatches to `servo-sg90`, `servo-mg996r`, and matching `robot-arm-4dof` pins (`BASE`/`SHOULDER`/`ELBOW`/`GRIPPER`).
- `MonitorTab.tsx`:
  - Show live cards when present on the bench:
    - **DC Motors:** Direction (`FWD` / `REV` / `STOP`), signed RPM, voltage, and mA.
    - **Servos & Robotic Arms:** Live angle readouts (`°`) for `SG90`, `MG996R`, and 4-DOF arm joints (`Base`, `Shoulder`, `Elbow`, `Gripper`).

#### G. New Starter Presets (`src/examples/presets.ts`)
1. **`uno-robot-car` ("2WD Robot Car (L298N)"):** Arduino Uno + L298N Driver + 2x `dc-motor-wheel` (`Left Motor`, `Right Motor`) + 9V DC Supply (`2000 mA` limit) with shared GND. Sketch cycles Forward 100%, Forward 50% PWM, Turn Left, Turn Right, Reverse, and Stop while logging to Serial.
2. **`uno-robot-arm` ("4-DOF Robotic Arm (PCA9685)"):** Arduino Uno + PCA9685 Driver + 4-DOF Robotic Arm + 5V DC Supply (`2000 mA` limit) with shared GND. Sketch uses `Adafruit_PWMServoDriver` to perform a smooth pick-and-place routine across all 4 joints while logging joint steps to Serial.

## Builder calls (settled for v1; user may override before approval)

1. **Touch drag-to-move requires selecting first:** On touch devices in `Select / Move` mode, tapping an unselected part selects it without moving it so single-finger orbit stays effortless; dragging an already-selected part moves it on the grid.
2. **L298N `ENA`/`ENB` default jumpers enabled:** Matches real L298N boards shipped with jumper caps on `ENA`/`ENB`; users wiring `ENA`/`ENB` to PWM pins automatically override the jumper with live PWM speed control.
3. **PCA9685 exposes 6 channels (`CH0–CH5`) instead of 16:** Covers up to 6-DOF robotic arms while keeping 3D header pins readable and easy to tap on mobile screens.
4. **PCA9685 `V+` is optional power rail pass-through/indicator:** Servos and the 4-DOF arm check their own `VCC`/`GND` power pins; `V+` on PCA9685 validates polarity/voltage when wired and lights the servo power indicator without forcing redundant wiring chains.
5. **Motor resistance default `30 Ω`:** Produces realistic ~200 mA draw at 6V and ~167 mA if wired straight to a 5V Arduino GPIO pin (automatically catching direct-GPIO wiring errors via existing `BOARD_CURRENT_LIMIT`).

## What is left to the builder

- Exact CSS spacing, z-index layering, and subtle animations within the Linear dark palette.
- Exact local coordinates of pins and Three.js sub-meshes for the 5 new parts (preserving `PITCH = 0.254` and clear pin spacing).
- Unit test organization across `tests/catalog.test.ts`, `tests/electrical.test.ts`, `tests/runtime.test.ts`, `tests/presets.test.ts`, and `tests/viewport-math.test.ts`.
