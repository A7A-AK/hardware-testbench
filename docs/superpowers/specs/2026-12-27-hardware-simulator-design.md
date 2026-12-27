# 3D Arduino and ESP32 hardware simulator design

## Intent and why

Build a local 3D hardware simulator named `bench3d` for prototyping and testing Arduino and ESP32 projects before buying or wiring physical hardware. Inside one browser workspace, you view 3D parts, connect pins with 3D wires, check the wiring for electrical faults, and upload Arduino `.ino` code to watch the wired 3D circuit respond live.

Target project directory once approved: `C:\Users\kakaa\.gemini\antigravity\scratch\bench3d`. On setup, copy `awesome-design-md/design-md/linear.app/DESIGN.md` to `DESIGN.md` in the project root and copy this specification to `docs/superpowers/specs/2026-12-27-hardware-simulator-design.md`.

## Goals, non-goals, and anti-goals

### Goals

1. 3D parts workbench: render 13 starter hardware components in Three.js with recognizable physical geometry, labeled pin headers, orbit/pan/zoom camera controls, and grid-snapped table placement (move, 90-degree rotate, delete).
2. 3D pin-to-pin wiring: hover any pin to inspect its name, role, and voltage rating; click two pins to route a colored 3D arched wire between them; click a wire to inspect its net voltage or delete it.
3. Breadboard internal connectivity: model a half-size breadboard with connected top and bottom power rails plus 5-hole vertical terminal strips so circuits routed through a breadboard behave like real hardware.
4. Electrical and wiring validator: solve DC node voltages and branch currents across wires, breadboard strips, resistors, voltage dividers, closed switches, polarized components, and MCU pin outputs, then report actionable diagnostics. Clicking any diagnostic highlights the affected parts, pins, and wires in 3D.
5. Built-in Arduino `.ino` sketch runner: upload `.ino` files or edit sketches in the app and run them against the wired 3D circuit with zero external compiler setup. Support both Arduino Uno R3 and ESP32 DevKit V1 boards.
6. Live 3D hardware feedback: animate LEDs (brightness by current, burnout visual on over-current), SG90 servo horn rotation, piezo buzzer visual pulse and optional Web Audio tone, 128x64 I2C OLED canvas screen, clickable push buttons, rotatable potentiometer, live sliders for ultrasonic distance and temperature/humidity sensors, and ESP32 3D antenna radio indicators when Wi-Fi or Bluetooth is active.
7. ESP32 Wi-Fi and Bluetooth emulation: simulate local Wi-Fi AP/STA connections, `WebServer` HTTP endpoints, `HTTPClient` requests (including cross-ESP32 virtual LAN routing and configurable mock endpoints), Classic `BluetoothSerial` terminal messaging, and BLE GATT services/characteristics/notifications, plus realistic radio current draw in the electrical power budget.
8. Portable save and load: export and import full circuit configurations (parts, transforms, parameters, wires, and board sketches) as JSON files, plus 4 built-in starter presets for immediate testing.

### Non-goals

- Full SPICE transient or AC analog simulation (capacitors, inductors, op-amps, oscilloscope waveforms).
- Native C++ compilation (`arduino-cli`, `avr-gcc`) or instruction-level AVR/Xtensa binary emulation.
- MicroPython runtime support.
- Real host OS Wi-Fi adapter or Bluetooth hardware packet transmission (wireless emulation runs in a deterministic virtual network inside the app).
- Importing external glTF/STEP CAD models or exporting PCB Gerber files.

### Anti-goals

- Freezing the browser tab on infinite loops or long `delay()` calls in user sketches.
- Coupling Three.js rendering to electrical math or sketch execution (the electrical solver and sketch runner are pure TypeScript modules tested with `bun test`).
- Unlabeled 3D pins that force users to guess which header hole they are wiring.
- Adding dozens of half-working parts instead of 13 reliable, electrically modeled parts.

## Constraints

- Host environment: Windows with Bun 1.2.18 and Git; no `arduino-cli` or Python installed.
- Stack: React, TypeScript, Vite, and raw Three.js (`three` + `OrbitControls`). No React-Three reconciler wrapper. Unit tests run via `bun test`.
- Design system: Linear (`linear.app/DESIGN.md`) applied across all panels and controls:
  - Canvas `#010102`, four-step panel ladder `#0f1011`, `#141516`, `#18191a`, `#191a1b`.
  - Hairline borders `#23252a`, `#34343a`, `#3e3e44`.
  - Ink `#f7f8f8`, muted `#d0d6e0`, subtle `#8a8f98`, tertiary `#62666d`.
  - Primary accent `#5e6ad2` (hover `#828fff`, focus `#5e69d1`) reserved for primary actions and active focus; semantic success `#27a644`.
  - Error red `#e5484d` and warning amber `#f5a623` used strictly inside the Electrical Check panel and 3D fault highlights.
  - Inter / system-ui sans for UI chrome and JetBrains Mono / monospace for code, pin tags, voltages, and serial logs.
- Ponytail discipline: minimum architecture that cleanly solves every requirement, with focused unit tests on the DC solver, ERC checks, breadboard topology, and `.ino` runner.

## Approaches considered

1. Local web app with React, TypeScript, and procedural Three.js on Bun and Vite (chosen). Runs directly in the browser on Bun 1.2.18 with no desktop packaging, keeps all 13 part definitions in code so adding new parts later is a single TypeScript entry, and allows fast unit testing of electrical and runtime logic. Trade-off: procedural 3D meshes are clean engineering models rather than scanned CAD files, and save/load uses browser JSON download/upload.
2. Desktop app with Electron or Tauri and external glTF CAD models (rejected). Adds native desktop packaging and external 3D asset files for every component, slowing iteration without improving simulation accuracy.
3. Native game engine such as Unity or Godot, or a 2D schematic canvas (dropped early). Game engines require heavy SDK installs; a 2D canvas cannot satisfy 3D viewing and 3D wiring.

## Decisions agreed with the user

- Hardware domain: Arduino and ESP32 boards with attached peripheral components.
- Core workflow: view parts in 3D, wire pins in 3D space, upload code and watch 3D simulation, check electricity and wiring.
- Code execution: built-in `.ino` Arduino sketch runner rather than a local compiler plus chip emulator.
- Wireless scope: virtual Wi-Fi (STA/AP, `WebServer`, `HTTPClient`) and Bluetooth (`BluetoothSerial` and BLE GATT) emulation for ESP32.
- Platform: Approach 1 (React, TypeScript, Three.js on Bun and Vite).
- Visual design system: Linear from `awesome-design-md/design-md/linear.app/DESIGN.md`.
- Starter component catalog: 13 parts listed below.

## Builder calls (settled for v1; override any of these before approval)

1. **General DC nodal solver (Modified Nodal Analysis)**: The electrical engine uses a small linear DC nodal solver with iterative diode clamping for LEDs rather than series-only Ohm's law. This supports resistor voltage dividers (such as stepping HC-SR04 5V `ECHO` down to 3.3V for ESP32), parallel branches, and pull-up/pull-down networks accurately. Digital signal tracing (`pulseIn`, `digitalRead`) also propagates through passive resistive dividers.
2. **Table placement with 3D wires into breadboard holes**: All 13 parts sit on the flat 3D workbench grid and connect to each other and to breadboard holes through 3D arched jumper wires (no direct snap-in leg insertion into breadboard holes in v1). This keeps placement, transforms, and wiring uniform and reliable across every part while preserving full breadboard strip connectivity.
3. **Isolated grounds, USB-powered default, and fault reporting on shorted rails**:
   - Separate boards and DC supplies have electrically isolated `GND` domains unless connected by a ground wire, so `MISSING_GROUND` catches real missing common-ground mistakes.
   - Arduino Uno and ESP32 default to `usbPowered: true` (toggleable in part properties) so dropping a board on the bench immediately powers its `5V`/`3.3V` rails. When `usbPowered` is false, `VIN` (`7–12V` on Uno, `5V` on ESP32) regulates down to `5V`/`3.3V`.
   - When a rail has a `SHORT_CIRCUIT`, static ERC still checks downstream components against nominal rail voltages so multiple faults report together, while live simulation clamps the shorted rail to `0V`.
4. **Static topology ERC plus dynamic runtime ERC**: Static ERC runs on every wiring or parameter edit (power rails, shorts, over/under-voltage, reverse polarity, missing ground, static LED over-current, I2C wiring). Sketch-dependent rules (`UNSUPPORTED_PIN_MODE`, GPIO output `PIN_CONFLICT`, GPIO-driven `LED_OVER_CURRENT`, live `BOARD_CURRENT_LIMIT`) run dynamically during simulation with no static C++ abstract interpreter.
5. **Concurrent multi-board execution**: Clicking `Run` runs every powered board on the bench that has a non-empty sketch in a shared simulation loop. Serial Monitor prefixes lines with board names when multiple boards exist and offers a board filter.
6. **Edit-locked simulation and non-blocking ERC errors**: While `Run` is active, placement, wiring, and code editing lock so 3D clicks actuate push buttons and potentiometers cleanly without accidental drags. ERC errors display prominently in the toolbar and Electrical tab but do not block `Run`, allowing users to observe fault behavior (such as burned-out LEDs or shorted rails) during simulation.

## Starter component catalog (13 parts)

Dimensions map millimeters to Three.js world units (`1 unit = 10 mm`; standard `2.54 mm` header pitch is `0.254` units).

### Boards (2)

1. Arduino Uno R3 (`arduino-uno`): 5V logic (`Vmax = 5.5V`), pins `D0`–`D13` (PWM on `D3, D5, D6, D9, D10, D11`), `A0`–`A5` (10-bit ADC 0–1023, `A4=SDA`, `A5=SCL`), `5V`, `3.3V`, `VIN` (7–12V regulated to 5V/3.3V when `usbPowered` is false), `GND` (x3). Max per-GPIO current 40 mA, total GPIO budget 200 mA. Onboard LED on `D13` and green power LED.
2. ESP32 DevKit V1 (`esp32-devkit`): 3.3V logic (`Vmax = 3.6V` on all GPIOs), 30-pin layout exposing `GPIO2, 4, 5, 12, 13, 14, 15, 16, 17, 18, 19, 21 (SDA), 22 (SCL), 23, 25, 26, 27, 32, 33, 34 (input-only), 35 (input-only)`, `3V3`, `VIN` (5V regulated to 3.3V when `usbPowered` is false), `GND` (x2). 12-bit ADC 0–4095, PWM on all output-capable GPIOs. Max per-GPIO current 40 mA, total GPIO budget 250 mA (plus +80 mA active Wi-Fi and +35 mA active Bluetooth/BLE added to board total supply current). Onboard blue LED on `GPIO2` and 3D PCB antenna radio status glow.

### Power and prototyping (2)

3. Half-size breadboard (`breadboard-half`): 30 columns (`a`–`e` linked vertically per column; `f`–`j` linked vertically per column) plus top and bottom `+` / `-` power rails. Every hole accepts 3D wire connections.
4. DC power supply (`dc-supply`): configurable voltage (`3.3V`, `5V`, `9V`, `12V`, default `5V`) and max current limit (default `1000 mA`), pins `VCC` and `GND`, with live load readout.

### Passives and outputs (5)

5. Resistor (`resistor`): configurable ohms (default `220`, presets `100`, `220`, `330`, `1k`, `2k`, `4.7k`, `10k`, custom value), live 4-band color rings on the 3D body, non-polarized pins `A` and `B`.
6. LED (`led`): configurable color (`red` Vf=2.0V, `green` Vf=2.2V, `blue` Vf=3.1V, `yellow` Vf=2.1V, `white` Vf=3.2V), polarized pins `ANODE (+)` and `CATHODE (-)`, rated 20 mA (error and burnout visual > 25 mA). Glows in 3D scaled by current.
7. Micro Servo SG90 (`servo-sg90`): pins `VCC` (4.8V–6V), `GND`, `SIG` (PWM angle 0–180 deg). Animated 3D horn rotates smoothly to commanded angle.
8. Piezo Buzzer (`buzzer`): pins `POS (+)` and `NEG (-)`, voltage 3V–5V. Visual sound-ring pulse in 3D when driven HIGH or by `tone()`, plus optional muted-by-default Web Audio oscillator.
9. 128x64 I2C OLED Display (`oled-ssd1306`): pins `VCC` (3.3V–5V), `GND`, `SCL`, `SDA`. Live 128x64 HTML canvas mapped onto the 3D glass screen, updated by `Adafruit_SSD1306` calls.

### Inputs and sensors (4)

10. Tactile Push Button (`push-button`): 2-terminal momentary NO switch (`A`, `B`). Clickable in 3D while running or via hold/latch control in the Monitor tab.
11. Rotary Potentiometer (`potentiometer`): configurable resistance (default `10k`), pins `VCC`, `SIG` (wiper), `GND`. Modeled as two series resistances `R * (1 - pos)` and `R * pos` in the nodal solver so divider loading is accurate. Knob rotates in 3D.
12. HC-SR04 Ultrasonic Sensor (`hc-sr04`): pins `VCC` (4.5V–5.5V; warns if powered from 3.3V), `TRIG`, `ECHO` (5V output; triggers `OVER_VOLTAGE` error if wired directly to a 3.3V ESP32 GPIO without a voltage divider), `GND`. Monitor slider sets target distance (`2 cm`–`400 cm`); `pulseIn(ECHO, HIGH)` returns `round(distanceCm * 58.2)` microseconds after a `TRIG` pulse.
13. DHT22 Sensor (`dht22`): pins `VCC` (3.3V–5V), `DATA`, `GND`. Monitor sliders set temperature (`-40°C`–`80°C`) and humidity (`0%`–`100%`), read via `DHT` calls.

## Electrical engine and wiring checks

The electrical engine (`src/electrical/`) is a pure TypeScript module that evaluates both static bench edits and dynamic simulation ticks.

### Netlist and DC nodal solver

1. Union-find merges pins connected by user wires, internal breadboard strips, and closed push buttons into electrical nets.
2. Each connected ground component establishes a reference domain (`0V`); sources without a path to a ground domain are tagged floating.
3. Known voltage sources (board `5V`/`3.3V` rails, `dc-supply`, and MCU GPIOs in `OUTPUT` or `INPUT_PULLUP` with `45k` internal pull-up) stamp conductance and voltage constraints into a small Modified Nodal Analysis (MNA) linear system solved via Gaussian elimination with partial pivoting.
4. Resistors, potentiometer wiper legs, and LEDs (piecewise-linear diode model: open below `Vf`, dynamic resistance `25 ohm` above `Vf`, solved in up to 8 clamping iterations) yield accurate node voltages and branch currents across series, parallel, and voltage-divider circuits.

### Electrical rules checks (ERC)

Every diagnostic includes `id`, `severity` (`error` | `warning`), `code`, `title`, `detail`, `fixHint`, `partIds`, `pinKeys`, and `wireIds`:

1. `SHORT_CIRCUIT` (error, static + dynamic): Power rail or driven `HIGH` output shares a net with `GND` or another power rail of different voltage with negligible resistance (`< 10 ohm`).
2. `OVER_VOLTAGE` (error, static + dynamic): Net voltage exceeds a connected pin's `maxVoltage` (including Arduino `5V` or HC-SR04 `5V ECHO` wired directly to an ESP32 `3.3V` GPIO, or `9V` DC supply wired to a `5V` pin).
3. `UNDER_VOLTAGE` (warning, static + dynamic): Powered peripheral receives voltage below its minimum operating voltage (such as `SG90` servo or `HC-SR04` powered from `3.3V`).
4. `LED_OVER_CURRENT` (error, static + dynamic): LED current exceeds `25 mA` (for example, wired without a current-limiting resistor). Marks the LED visually burned out during simulation.
5. `REVERSE_POLARITY` (error, static + dynamic): Polarized device has `VCC`/`ANODE` at lower voltage than `GND`/`CATHODE`.
6. `MISSING_GROUND` (warning, static + dynamic): Powered component or cross-board signal has no conductive return path to a shared `GND` reference.
7. `PIN_CONFLICT` (error, dynamic): Two active voltage outputs on the same net drive opposing states, or a sketch writes to an ESP32 input-only pin (`GPIO34`, `GPIO35`).
8. `BOARD_CURRENT_LIMIT` (warning/error, dynamic): Single GPIO exceeds `40 mA` (error) or total active board GPIO current exceeds `200 mA` on Arduino Uno / `250 mA` on ESP32 (warning).
9. `UNSUPPORTED_PIN_MODE` (warning, static for I2C + dynamic for sketch calls): Sketch calls `analogWrite` on a non-PWM Uno pin, `analogRead` on a non-ADC pin, or I2C OLED wired to non-SDA/SCL pins.

## Built-in Arduino sketch runner

The runtime (`src/runtime/`) accepts standard `.ino` source text bound to each board instance.

### Supported language subset

- Preprocessor: `#define NAME VALUE`, `#include <Servo.h>`, `#include <Wire.h>`, `#include <Adafruit_SSD1306.h>`, `#include <DHT.h>`, `#include <WiFi.h>`, `#include <WebServer.h>`, `#include <HTTPClient.h>`, `#include <BluetoothSerial.h>`, `#include <BLEDevice.h>`. Unknown includes report a clear warning.
- Language constructs: `void`, `int`, `long`, `unsigned long`, `float`, `double`, `bool`, `byte`, `char`, `const`, `String`, 1D arrays, helper functions, `if`/`else`, `for`, `while`, `do`/`while`, `switch`/`case`, arithmetic, bitwise, and boolean operators.
- Arduino and ESP32 APIs:
  - Constants: `HIGH`, `LOW`, `INPUT`, `OUTPUT`, `INPUT_PULLUP`, `LED_BUILTIN`, `A0`–`A5`, `SSD1306_SWITCHCAPVCC`, `WHITE`, `BLACK`, `DHT22`, `WIFI_STA`, `WIFI_AP`, `WIFI_AP_STA`, `WL_CONNECTED`, `WL_DISCONNECTED`, `WL_CONNECT_FAILED`.
  - Digital & Analog I/O: `pinMode`, `digitalWrite`, `digitalRead`, `analogRead`, `analogWrite`, `ledcAttach`, `ledcWrite`.
  - Timing & Math: `delay`, `delayMicroseconds`, `millis`, `micros`, `map`, `constrain`, `min`, `max`, `abs`, `random`.
  - Peripherals: `Serial.begin/print/println`, `tone/noTone`, `pulseIn`, `Servo` (`attach`, `write`, `read`), `DHT` (`begin`, `readTemperature`, `readHumidity`), `Adafruit_SSD1306` (`begin`, `clearDisplay`, `setTextSize`, `setTextColor`, `setCursor`, `print`, `println`, `drawPixel`, `drawLine`, `drawRect`, `fillRect`, `display`).
  - ESP32 Wi-Fi: `WiFi.mode`, `WiFi.begin`, `WiFi.softAP`, `WiFi.disconnect`, `WiFi.status`, `WiFi.localIP`, `WiFi.softAPIP`, `WiFi.RSSI`, `WiFi.scanNetworks`, `WiFi.SSID`; `WebServer` (`on`, `begin`, `handleClient`, `send`, `arg`, `hasArg`, `uri`); `HTTPClient` (`begin`, `GET`, `POST`, `addHeader`, `getString`, `end`).
  - ESP32 Bluetooth: `BluetoothSerial` (`begin`, `end`, `available`, `read`, `readString`, `readStringUntil`, `print`, `println`, `write`, `hasClient`); `BLEDevice` (`init`, `createServer`, `startAdvertising`), `BLEServer` (`createService`), `BLEService` (`createCharacteristic`, `start`), `BLECharacteristic` (`setValue`, `getValue`, `notify`, `onWrite`).

### ESP32 Wi-Fi and Bluetooth virtual network (`src/wireless/`)

A deterministic in-memory `VirtualWirelessHub` connects all ESP32 boards on the bench with zero host network dependencies:

- **Virtual Wi-Fi Access Points**: Ships with a default bench AP (`BenchNet` / `12345678`, configurable SSID, password, RSSI, and online/offline toggle in the Wireless tab). Calling `WiFi.begin(ssid, pass)` validates credentials against configured APs (or accepts any SSID when "Open test AP" mode is enabled), assigns a deterministic LAN IP (`192.168.1.101`, `.102`, ...), and updates board state.
- **Virtual HTTP Server and Client**: Registered `WebServer` routes appear as clickable endpoints in the Wireless tab so the user can send `GET` / `POST` requests with query params or payloads and inspect status code + response body live. Outbound `HTTPClient` calls route either to another ESP32 on the same virtual LAN (by IP) or to user-editable virtual mock endpoints, logging every request and response.
- **Classic Bluetooth Serial**: Advertises each ESP32's `BluetoothSerial` device name in the Wireless tab with a Pair/Connect toggle, live RX/TX log, and message composer that feeds `SerialBT.available()` / `readStringUntil('\n')`.
- **BLE GATT Inspector**: Lists each advertising ESP32 BLE device, its services, and characteristics with live Read, Write, and Notify streams.
- **Board guard**: Calling ESP32 Wi-Fi or Bluetooth APIs on an Arduino Uno reports a clear compile/runtime diagnostic stating that Arduino Uno has no onboard Wi-Fi or Bluetooth radio.

### Safe async execution

- A lightweight transpiler converts `.ino` C++ syntax into an `async` JavaScript body receiving a sandboxed hardware API object with no DOM or network access.
- Every `for`/`while` loop and `loop()` iteration inserts a cooperative yield check so infinite loops never freeze the UI.
- `delay(ms)` awaits a cancellable timer that stops cleanly on `Stop`.
- Syntax and runtime errors report line numbers and plain-English messages in the Code tab.

## UI layout and Linear design system

Full-viewport workbench styled with `linear.app/DESIGN.md`:

- **Top bar** (`56px`, `#010102`, `1px solid #23252a`): `bench3d` wordmark, Preset selector, Interaction mode segmented pill (`Select / Move`, `Wire`), wire color swatches, Electrical status pill, `Run` / `Stop` primary CTA (`#5e6ad2`), and `Save JSON` / `Load JSON` buttons.
- **Left catalog rail** (`240px`, `#0f1011`, `1px solid #23252a`): Search filter and 4 groups (Boards, Power & Prototyping, Outputs, Inputs & Sensors). Clicking a part places it at an open table slot and selects it.
- **Center 3D viewport**: Dark studio bench with millimeter grid, directional + rim lighting, smooth OrbitControls, pin hover badge (`Board · Pin · Role · Rated V · Live V`), and bottom-left floating selection bar (Rotate 90°, Delete, part properties). Locked against accidental edits while running so clicks actuate 3D buttons and potentiometers directly.
- **Right inspector drawer** (`380px`, `#0f1011`, `1px solid #23252a`, collapsible):
  - `Code`: Board selector, `.ino` file upload, monospace editor with line numbers, compile/runtime status.
  - `Electrical`: Pass/fail summary, per-board estimated current (including active Wi-Fi/Bluetooth radio draw), clickable diagnostic cards (highlight and focus in 3D), and collapsible Net Voltage table.
  - `Monitor`: Board-filterable `Serial` output console with Clear button plus interactive controls for placed inputs and sensors (button press/hold, potentiometer slider, HC-SR04 distance cm, DHT22 temp/humidity, buzzer mute toggle).
  - `Wireless`: Virtual Wi-Fi AP settings and live board IP/RSSI status, interactive HTTP client for ESP32 `WebServer` routes plus outbound `HTTPClient` log and mock responses, Classic Bluetooth Serial terminal, and BLE GATT characteristic reader/writer.

## Built-in starter presets

1. **Uno Servo and LED** (default): Arduino Uno R3, half-size breadboard, 220-ohm resistor, red LED on `D13`, push button on `D2` (`INPUT_PULLUP`), potentiometer on `A0`, and SG90 servo on `D9`. Preloaded sketch maps the potentiometer to servo angle and toggles the LED on button press. Passes electrical checks with 0 errors.
2. **ESP32 Sensor Monitor**: ESP32 DevKit V1, DHT22 on `GPIO4`, HC-SR04 (`TRIG=GPIO5`, `ECHO` stepped down through a `1k` + `2k` resistor voltage divider to `GPIO19` at 3.33V, powered from `VIN` 5V), I2C OLED on `GPIO21/GPIO22`, and piezo buzzer on `GPIO18`. Preloaded sketch prints live temp, humidity, and distance onto the 3D OLED screen and triggers the buzzer below 20 cm. Passes electrical checks with 0 errors.
3. **ESP32 Wi-Fi and Bluetooth Remote**: ESP32 DevKit V1, 220-ohm resistor, green LED on `GPIO25`, SG90 servo on `GPIO26` (powered from `VIN` 5V), and I2C OLED on `GPIO21/GPIO22`. Preloaded sketch connects to `BenchNet`, serves HTTP routes (`GET /status`, `GET /led?state=on|off`, `GET /servo?angle=0..180`), accepts Bluetooth Serial commands (`LED ON`, `LED OFF`, `SERVO 90`), and exposes a BLE control characteristic while displaying connection state and IP on the 3D OLED. Passes electrical checks with 0 errors.
4. **Wiring Fault Demo**: Arduino Uno R3 + ESP32 DevKit V1 sharing a `GND` wire with Uno `5V` wired directly into ESP32 `GPIO13` (`OVER_VOLTAGE`), a red LED wired across Uno `5V` and `GND` with no resistor (`LED_OVER_CURRENT`), and a `5V` DC supply with `VCC` shorted to `GND` (`SHORT_CIRCUIT`). Demonstrates all 3 error classes with 3D highlighting.

## Verification plan

- Unit tests (`bun test`):
  - Breadboard strip topology and netlist union-find.
  - DC nodal solver accuracy (series resistor + LED, parallel branches, 1k/2k voltage divider yielding 3.33V from 5V, potentiometer divider).
  - Every ERC rule (short circuit, 5V-to-3.3V over-voltage, under-voltage, LED over-current, reverse polarity, missing ground, pin conflict, board current budget including ESP32 radio draw, unsupported pin mode).
  - Arduino `.ino` transpiler and runtime execution for all 4 preset sketches plus loop-yield protection against `while(true) {}`.
  - Virtual Wi-Fi and Bluetooth hub tests (`WiFi.begin` auth, `WebServer` route dispatch, cross-ESP32 `HTTPClient` routing, `BluetoothSerial` RX/TX buffering, BLE GATT read/write/notify, and Arduino Uno radio guard).
  - JSON save/load round-trip validation.
- Build and visual verification:
  - `bun run build` succeeds with zero TypeScript or Vite errors.
  - Open the live app in the browser and verify the 3D workbench, wiring interaction, all 4 presets, electrical diagnostics, and live 3D simulation.

## Left to the builder

- Exact procedural Three.js mesh geometry, colors, and silkscreen canvas textures for the 13 parts, provided pin world positions match catalog coordinates.
- Exact `.ino` transpiler internals, provided all supported constructs execute accurately and unsupported syntax returns clear line-numbered errors.
- Keyboard shortcuts (`R` rotate, `Delete`/`Backspace` remove, `Escape` cancel wire, `W` wire mode, `Space` run/stop when not editing code).
- Auto-placement spacing algorithm when spawning new parts so they do not overlap on the bench.
