import type { CircuitProject, PartInstance } from "../types/circuit";

type Params = PartInstance["params"];

export interface PresetDefinition {
  id: string;
  name: string;
  description: string;
  create: () => CircuitProject;
}

const UNO_SERVO_LED_SKETCH = `#include <Servo.h>

Servo arm;
const int LED_PIN = 13;
const int BTN_PIN = 2;
const int POT_PIN = A0;

bool ledState = true;
int lastBtn = HIGH;

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  pinMode(BTN_PIN, INPUT_PULLUP);
  arm.attach(9);
  digitalWrite(LED_PIN, HIGH);
  Serial.println("Uno Servo & LED ready. Click button or turn pot.");
}

void loop() {
  int pot = analogRead(POT_PIN);
  int angle = map(pot, 0, 1023, 0, 180);
  arm.write(angle);

  int btn = digitalRead(BTN_PIN);
  if (btn == LOW && lastBtn == HIGH) {
    ledState = !ledState;
    digitalWrite(LED_PIN, ledState ? HIGH : LOW);
    Serial.println(ledState ? "LED -> ON" : "LED -> OFF");
  }
  lastBtn = btn;
  delay(40);
}
`;

const ESP32_SENSOR_MONITOR_SKETCH = `#include <Wire.h>
#include <Adafruit_SSD1306.h>
#include <DHT.h>

#define TRIG_PIN 5
#define ECHO_PIN 19
#define BUZZER_PIN 18

DHT dht(4, DHT22);
Adafruit_SSD1306 display(128, 64);

void setup() {
  Serial.begin(115200);
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  dht.begin();
  display.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  Serial.println("ESP32 Sensor Monitor started");
}

void loop() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);

  long duration = pulseIn(ECHO_PIN, HIGH);
  int distCm = (int)(duration / 58.2);
  float temp = dht.readTemperature();
  float hum = dht.readHumidity();

  if (distCm > 0 && distCm < 20) {
    tone(BUZZER_PIN, 1800);
  } else {
    noTone(BUZZER_PIN);
  }

  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(WHITE);
  display.setCursor(0, 0);
  display.println("ESP32 SENSOR HUB");
  display.drawLine(0, 10, 127, 10, WHITE);
  display.setCursor(0, 16);
  display.print("Temp: ");
  display.print(temp);
  display.println(" C");
  display.setCursor(0, 28);
  display.print("Hum : ");
  display.print(hum);
  display.println(" %");
  display.setCursor(0, 42);
  display.print("Dist: ");
  display.print(distCm);
  display.println(" cm");
  display.display();

  Serial.print("T=");
  Serial.print(temp);
  Serial.print("C H=");
  Serial.print(hum);
  Serial.print("% D=");
  Serial.print(distCm);
  Serial.println("cm");

  delay(250);
}
`;

const ESP32_WIRELESS_REMOTE_SKETCH = `#include <WiFi.h>
#include <WebServer.h>
#include <BluetoothSerial.h>
#include <BLEDevice.h>
#include <Servo.h>
#include <Adafruit_SSD1306.h>

const int LED_PIN = 25;
const int SERVO_PIN = 26;

WebServer server(80);
BluetoothSerial SerialBT;
Servo gateServo;
Adafruit_SSD1306 display(128, 64);

bool ledOn = false;
int servoAngle = 90;
BLECharacteristic* ctrlChar = null;

void updateOled() {
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(WHITE);
  display.setCursor(0, 0);
  display.println("ESP32 WIRELESS");
  display.setCursor(0, 12);
  display.print("IP: ");
  display.println(WiFi.localIP());
  display.setCursor(0, 26);
  display.print("LED: ");
  display.println(ledOn ? "ON" : "OFF");
  display.setCursor(0, 38);
  display.print("SERVO: ");
  display.print(servoAngle);
  display.println(" deg");
  display.setCursor(0, 52);
  display.println("BT: BenchESP32");
  display.display();
}

void applyCommand(String cmd) {
  String clean = cmd.trim().toUpperCase();
  if (clean == "LED ON") {
    ledOn = true;
    digitalWrite(LED_PIN, HIGH);
  } else if (clean == "LED OFF") {
    ledOn = false;
    digitalWrite(LED_PIN, LOW);
  } else if (clean.startsWith("SERVO ")) {
    int deg = constrain(clean.substring(6).toInt(), 0, 180);
    servoAngle = deg;
    gateServo.write(servoAngle);
  }
  updateOled();
}

void handleStatus() {
  String json = String("{\\"led\\":") + (ledOn ? "true" : "false") + ",\\"servo\\":" + servoAngle + "}";
  server.send(200, "application/json", json);
}

void handleLed() {
  if (server.hasArg("state")) {
    String s = server.arg("state").toLowerCase();
    ledOn = (s == "on" || s == "1");
    digitalWrite(LED_PIN, ledOn ? HIGH : LOW);
    updateOled();
  }
  server.send(200, "text/plain", ledOn ? "LED ON" : "LED OFF");
}

void handleServo() {
  if (server.hasArg("angle")) {
    servoAngle = constrain(server.arg("angle").toInt(), 0, 180);
    gateServo.write(servoAngle);
    updateOled();
  }
  server.send(200, "text/plain", String("SERVO ") + servoAngle);
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  pinMode(2, OUTPUT);
  gateServo.attach(SERVO_PIN);
  gateServo.write(servoAngle);
  display.begin(SSD1306_SWITCHCAPVCC, 0x3C);

  WiFi.mode(WIFI_STA);
  WiFi.begin("BenchNet", "12345678");
  server.on("/status", handleStatus);
  server.on("/led", handleLed);
  server.on("/servo", handleServo);
  server.begin();

  SerialBT.begin("BenchESP32");
  BLEDevice.init("BenchESP32-BLE");
  BLEServer* pServer = BLEDevice.createServer();
  BLEService* pService = pServer->createService("180A");
  ctrlChar = pService->createCharacteristic("2A57", 0);
  ctrlChar->setValue("READY");
  ctrlChar->onWrite(applyCommand);
  pService->start();
  BLEDevice.startAdvertising();

  digitalWrite(2, WiFi.status() == WL_CONNECTED ? HIGH : LOW);
  updateOled();
  Serial.print("Wi-Fi connected at ");
  Serial.println(WiFi.localIP());
}

void loop() {
  server.handleClient();
  if (SerialBT.available() > 0) {
    String line = SerialBT.readStringUntil('\\n');
    applyCommand(line);
    SerialBT.println(String("ACK: ") + line);
    Serial.println(String("[BT] ") + line);
  }
  delay(20);
}
`;

const UNO_ROBOT_CAR_SKETCH = `// 2WD Robot Car with L298N Dual H-Bridge Motor Driver
const int ENA = 5;
const int IN1 = 7;
const int IN2 = 8;
const int IN3 = 9;
const int IN4 = 10;
const int ENB = 6;

void setMotors(int leftSpeed, int rightSpeed) {
  digitalWrite(IN1, leftSpeed > 0 ? HIGH : LOW);
  digitalWrite(IN2, leftSpeed < 0 ? HIGH : LOW);
  analogWrite(ENA, abs(leftSpeed));

  digitalWrite(IN3, rightSpeed > 0 ? HIGH : LOW);
  digitalWrite(IN4, rightSpeed < 0 ? HIGH : LOW);
  analogWrite(ENB, abs(rightSpeed));
}

void setup() {
  Serial.begin(115200);
  pinMode(ENA, OUTPUT);
  pinMode(IN1, OUTPUT);
  pinMode(IN2, OUTPUT);
  pinMode(IN3, OUTPUT);
  pinMode(IN4, OUTPUT);
  pinMode(ENB, OUTPUT);
  Serial.println("2WD Robot Car ready");
}

void loop() {
  Serial.println("Forward 100%");
  setMotors(255, 255);
  delay(1500);

  Serial.println("Cruise 50%");
  setMotors(128, 128);
  delay(1200);

  Serial.println("Spin Left");
  setMotors(-180, 180);
  delay(900);

  Serial.println("Spin Right");
  setMotors(180, -180);
  delay(900);

  Serial.println("Reverse");
  setMotors(-200, -200);
  delay(1200);

  Serial.println("Stop");
  setMotors(0, 0);
  delay(800);
}
`;

const UNO_ROBOT_ARM_SKETCH = `#include <Wire.h>
#include <Adafruit_PWMServoDriver.h>

Adafruit_PWMServoDriver pwm = Adafruit_PWMServoDriver(0x40);

void setJoint(int ch, int deg) {
  int us = map(constrain(deg, 0, 180), 0, 180, 500, 2500);
  pwm.writeMicroseconds(ch, us);
}

void setup() {
  Serial.begin(115200);
  pwm.begin();
  pwm.setPWMFreq(50);
  Serial.println("4-DOF Robotic Arm (PCA9685) ready");
}

void loop() {
  Serial.println("Reach & Open Gripper");
  setJoint(0, 40);
  setJoint(1, 130);
  setJoint(2, 120);
  setJoint(3, 150);
  delay(1200);

  Serial.println("Grab Object");
  setJoint(3, 25);
  delay(800);

  Serial.println("Lift & Swing Base");
  setJoint(1, 75);
  setJoint(2, 70);
  setJoint(0, 145);
  delay(1400);

  Serial.println("Place & Release");
  setJoint(1, 125);
  setJoint(2, 115);
  setJoint(3, 150);
  delay(1000);

  Serial.println("Home");
  setJoint(0, 90);
  setJoint(1, 90);
  setJoint(2, 90);
  setJoint(3, 45);
  delay(1000);
}
`;

export const PRESETS: PresetDefinition[] = [
  {
    id: "uno-servo-led",
    name: "Uno Servo & LED",
    description: "Arduino Uno R3 with breadboard LED, tactile button, potentiometer, and SG90 servo (0 errors).",
    create: () => ({
      version: 1,
      name: "Uno Servo & LED",
      parts: [
        {
          id: "uno1",
          type: "arduino-uno",
          label: "Uno R3",
          x: -5.08,
          z: 0,
          rotationY: 0,
          params: { usbPowered: true } as Params,
          sketch: UNO_SERVO_LED_SKETCH,
        },
        {
          id: "bb1",
          type: "breadboard-half",
          label: "Breadboard",
          x: 4.572,
          z: 0,
          rotationY: 0,
          params: {} as Params,
          sketch: "",
        },
        {
          id: "r1",
          type: "resistor",
          label: "R1 (220Ω)",
          x: 2.286,
          z: -4.572,
          rotationY: 0,
          params: { ohms: 220 } as Params,
          sketch: "",
        },
        {
          id: "led1",
          type: "led",
          label: "Status LED",
          x: 5.08,
          z: -4.572,
          rotationY: 0,
          params: { color: "red" } as Params,
          sketch: "",
        },
        {
          id: "btn1",
          type: "push-button",
          label: "Toggle Btn",
          x: 7.62,
          z: -4.572,
          rotationY: 0,
          params: {} as Params,
          sketch: "",
        },
        {
          id: "pot1",
          type: "potentiometer",
          label: "Angle Pot",
          x: -4.572,
          z: 4.826,
          rotationY: 0,
          params: { ohms: 10000, position: 0.5 } as Params,
          sketch: "",
        },
        {
          id: "servo1",
          type: "servo-sg90",
          label: "Arm Servo",
          x: 4.572,
          z: 4.826,
          rotationY: 0,
          params: { angle: 90 } as Params,
          sketch: "",
        },
      ],
      wires: [
        // Power rails on breadboard
        { id: "w1", from: "uno1:5V", to: "bb1:bot+1", color: "#ef4444" },
        { id: "w2", from: "uno1:GND1", to: "bb1:bot-1", color: "#262930" },
        { id: "w3", from: "bb1:bot-2", to: "bb1:top-2", color: "#262930" },
        // LED through breadboard & 220 ohm resistor on D13
        { id: "w4", from: "uno1:D13", to: "bb1:a5", color: "#f97316" },
        { id: "w5", from: "bb1:e5", to: "r1:A", color: "#f97316" },
        { id: "w6", from: "r1:B", to: "led1:ANODE", color: "#eab308" },
        { id: "w7", from: "led1:CATHODE", to: "bb1:top-12", color: "#262930" },
        // Push button on D2 -> GND
        { id: "w8", from: "uno1:D2", to: "btn1:A", color: "#3b82f6" },
        { id: "w9", from: "btn1:B", to: "bb1:top-20", color: "#262930" },
        // Potentiometer on A0
        { id: "w10", from: "bb1:bot+5", to: "pot1:VCC", color: "#ef4444" },
        { id: "w11", from: "bb1:bot-5", to: "pot1:GND", color: "#262930" },
        { id: "w12", from: "pot1:SIG", to: "uno1:A0", color: "#22c55e" },
        // Servo on D9
        { id: "w13", from: "bb1:bot+15", to: "servo1:VCC", color: "#ef4444" },
        { id: "w14", from: "bb1:bot-15", to: "servo1:GND", color: "#262930" },
        { id: "w15", from: "uno1:D9", to: "servo1:SIG", color: "#a855f7" },
      ],
    }),
  },
  {
    id: "esp32-sensor-monitor",
    name: "ESP32 Sensor Monitor",
    description: "ESP32 with DHT22, HC-SR04 (1k/2k divider on ECHO), I2C OLED, and piezo buzzer (0 errors).",
    create: () => ({
      version: 1,
      name: "ESP32 Sensor Monitor",
      parts: [
        {
          id: "esp1",
          type: "esp32-devkit",
          label: "ESP32 DevKit",
          x: -4.572,
          z: 0,
          rotationY: 0,
          params: { usbPowered: true } as Params,
          sketch: ESP32_SENSOR_MONITOR_SKETCH,
        },
        {
          id: "dht1",
          type: "dht22",
          label: "DHT22",
          x: -4.572,
          z: -4.572,
          rotationY: 0,
          params: { tempC: 24.5, humidity: 54 } as Params,
          sketch: "",
        },
        {
          id: "us1",
          type: "hc-sr04",
          label: "HC-SR04",
          x: 2.54,
          z: -4.572,
          rotationY: 0,
          params: { distanceCm: 32 } as Params,
          sketch: "",
        },
        {
          id: "r1",
          type: "resistor",
          label: "R1 (1kΩ)",
          x: 1.524,
          z: -1.524,
          rotationY: 0,
          params: { ohms: 1000 } as Params,
          sketch: "",
        },
        {
          id: "r2",
          type: "resistor",
          label: "R2 (2kΩ)",
          x: 4.318,
          z: -1.524,
          rotationY: 0,
          params: { ohms: 2000 } as Params,
          sketch: "",
        },
        {
          id: "oled1",
          type: "oled-ssd1306",
          label: "OLED 128x64",
          x: 2.54,
          z: 3.048,
          rotationY: 0,
          params: {} as Params,
          sketch: "",
        },
        {
          id: "buz1",
          type: "buzzer",
          label: "Alert Buzzer",
          x: -3.556,
          z: 3.81,
          rotationY: 0,
          params: {} as Params,
          sketch: "",
        },
      ],
      wires: [
        // DHT22
        { id: "w1", from: "esp1:3V3", to: "dht1:VCC", color: "#ef4444" },
        { id: "w2", from: "esp1:GND1", to: "dht1:GND", color: "#262930" },
        { id: "w3", from: "esp1:GPIO4", to: "dht1:DATA", color: "#22c55e" },
        // HC-SR04 powered from VIN (5V USB) with 1k+2k divider on ECHO -> GPIO19 (3.33V)
        { id: "w4", from: "esp1:VIN", to: "us1:VCC", color: "#ef4444" },
        { id: "w5", from: "esp1:GND1", to: "us1:GND", color: "#262930" },
        { id: "w6", from: "esp1:GPIO5", to: "us1:TRIG", color: "#3b82f6" },
        { id: "w7", from: "us1:ECHO", to: "r1:A", color: "#eab308" },
        { id: "w8", from: "r1:B", to: "r2:A", color: "#22c55e" },
        { id: "w9", from: "r1:B", to: "esp1:GPIO19", color: "#22c55e" },
        { id: "w10", from: "r2:B", to: "esp1:GND1", color: "#262930" },
        // OLED I2C
        { id: "w11", from: "esp1:3V3", to: "oled1:VCC", color: "#ef4444" },
        { id: "w12", from: "esp1:GND2", to: "oled1:GND", color: "#262930" },
        { id: "w13", from: "esp1:GPIO21", to: "oled1:SDA", color: "#3b82f6" },
        { id: "w14", from: "esp1:GPIO22", to: "oled1:SCL", color: "#a855f7" },
        // Piezo Buzzer
        { id: "w15", from: "esp1:GPIO18", to: "buz1:POS", color: "#f97316" },
        { id: "w16", from: "esp1:GND2", to: "buz1:NEG", color: "#262930" },
      ],
    }),
  },
  {
    id: "esp32-wireless-remote",
    name: "ESP32 Wi-Fi & BT Remote",
    description: "ESP32 serving HTTP endpoints, Classic Bluetooth Serial, and BLE GATT controlling an LED, servo, and OLED.",
    create: () => ({
      version: 1,
      name: "ESP32 Wi-Fi & BT Remote",
      parts: [
        {
          id: "esp1",
          type: "esp32-devkit",
          label: "ESP32 Wireless",
          x: -3.81,
          z: 0,
          rotationY: 0,
          params: { usbPowered: true } as Params,
          sketch: ESP32_WIRELESS_REMOTE_SKETCH,
        },
        {
          id: "r1",
          type: "resistor",
          label: "R1 (220Ω)",
          x: 2.032,
          z: -2.54,
          rotationY: 0,
          params: { ohms: 220 } as Params,
          sketch: "",
        },
        {
          id: "led1",
          type: "led",
          label: "Remote LED",
          x: 4.572,
          z: -2.54,
          rotationY: 0,
          params: { color: "green" } as Params,
          sketch: "",
        },
        {
          id: "servo1",
          type: "servo-sg90",
          label: "Gate Servo",
          x: 3.556,
          z: 0.762,
          rotationY: 0,
          params: { angle: 90 } as Params,
          sketch: "",
        },
        {
          id: "oled1",
          type: "oled-ssd1306",
          label: "Status OLED",
          x: -2.032,
          z: 4.064,
          rotationY: 0,
          params: {} as Params,
          sketch: "",
        },
      ],
      wires: [
        // Green LED on GPIO25 through 220 ohm resistor
        { id: "w1", from: "esp1:GPIO25", to: "r1:A", color: "#22c55e" },
        { id: "w2", from: "r1:B", to: "led1:ANODE", color: "#22c55e" },
        { id: "w3", from: "led1:CATHODE", to: "esp1:GND1", color: "#262930" },
        // Servo on GPIO26 powered from VIN 5V
        { id: "w4", from: "esp1:VIN", to: "servo1:VCC", color: "#ef4444" },
        { id: "w5", from: "esp1:GND2", to: "servo1:GND", color: "#262930" },
        { id: "w6", from: "esp1:GPIO26", to: "servo1:SIG", color: "#eab308" },
        // OLED I2C
        { id: "w7", from: "esp1:3V3", to: "oled1:VCC", color: "#ef4444" },
        { id: "w8", from: "esp1:GND2", to: "oled1:GND", color: "#262930" },
        { id: "w9", from: "esp1:GPIO21", to: "oled1:SDA", color: "#3b82f6" },
        { id: "w10", from: "esp1:GPIO22", to: "oled1:SCL", color: "#a855f7" },
      ],
    }),
  },
  {
    id: "wiring-fault-demo",
    name: "Wiring Fault Demo",
    description: "Intentional OVER_VOLTAGE, LED_OVER_CURRENT, and SHORT_CIRCUIT faults to demonstrate 3D ERC highlights.",
    create: () => ({
      version: 1,
      name: "Wiring Fault Demo",
      parts: [
        {
          id: "uno1",
          type: "arduino-uno",
          label: "Uno R3 (5V)",
          x: -5.08,
          z: -1.524,
          rotationY: 0,
          params: { usbPowered: true } as Params,
          sketch: "void setup() { Serial.begin(115200); Serial.println(\"Fault demo running\"); }\nvoid loop() { delay(500); }",
        },
        {
          id: "esp1",
          type: "esp32-devkit",
          label: "ESP32 (3.3V)",
          x: 4.064,
          z: -1.524,
          rotationY: 0,
          params: { usbPowered: true } as Params,
          sketch: "",
        },
        {
          id: "led1",
          type: "led",
          label: "Unprotected LED",
          x: -4.572,
          z: 3.556,
          rotationY: 0,
          params: { color: "red" } as Params,
          sketch: "",
        },
        {
          id: "psu1",
          type: "dc-supply",
          label: "Shorted 5V PSU",
          x: 3.556,
          z: 3.556,
          rotationY: 0,
          params: { voltage: 5, maxCurrentMa: 1000 } as Params,
          sketch: "",
        },
      ],
      wires: [
        // Shared GND + 5V directly into 3.3V ESP32 GPIO13 -> OVER_VOLTAGE
        { id: "w1", from: "uno1:GND1", to: "esp1:GND1", color: "#262930" },
        { id: "w2", from: "uno1:5V", to: "esp1:GPIO13", color: "#ef4444" },
        // Red LED directly across 5V and GND -> LED_OVER_CURRENT
        { id: "w3", from: "uno1:5V", to: "led1:ANODE", color: "#f97316" },
        { id: "w4", from: "led1:CATHODE", to: "uno1:GND2", color: "#262930" },
        // DC supply shorted VCC to GND -> SHORT_CIRCUIT
        { id: "w5", from: "psu1:VCC", to: "psu1:GND", color: "#ef4444" },
      ],
    }),
  },
  {
    id: "uno-robot-car",
    name: "2WD Robot Car (L298N)",
    description: "Arduino Uno + L298N Dual H-Bridge + 2x TT Geared Wheel Motors + 9V Supply cycling forward, PWM cruise, turns, and reverse.",
    create: () => ({
      version: 1,
      name: "2WD Robot Car (L298N)",
      parts: [
        {
          id: "uno1",
          type: "arduino-uno",
          label: "Uno R3",
          x: -6.096,
          z: 0,
          rotationY: 0,
          params: { usbPowered: true } as Params,
          sketch: UNO_ROBOT_CAR_SKETCH,
        },
        {
          id: "psu1",
          type: "dc-supply",
          label: "9V Battery",
          x: -6.096,
          z: 5.588,
          rotationY: 0,
          params: { voltage: 9, maxCurrentMa: 2000, enabled: true } as Params,
          sketch: "",
        },
        {
          id: "drv1",
          type: "l298n-driver",
          label: "L298N Driver",
          x: 1.524,
          z: 0,
          rotationY: 0,
          params: { enaJumper: false, enbJumper: false, reg5vEnabled: true } as Params,
          sketch: "",
        },
        {
          id: "motorL",
          type: "dc-motor-wheel",
          label: "Left Wheel",
          x: 1.524,
          z: -5.588,
          rotationY: 0,
          params: { resistanceOhms: 30, maxRpm: 200 } as Params,
          sketch: "",
        },
        {
          id: "motorR",
          type: "dc-motor-wheel",
          label: "Right Wheel",
          x: 7.62,
          z: 0,
          rotationY: 0,
          params: { resistanceOhms: 30, maxRpm: 200 } as Params,
          sketch: "",
        },
      ],
      wires: [
        // 9V battery power + shared GND with Uno
        { id: "w1", from: "psu1:VCC", to: "drv1:VS", color: "#ef4444" },
        { id: "w2", from: "psu1:GND", to: "drv1:GND", color: "#262930" },
        { id: "w3", from: "uno1:GND1", to: "drv1:GND", color: "#262930" },
        // L298N logic + PWM control
        { id: "w4", from: "uno1:D5", to: "drv1:ENA", color: "#a855f7" },
        { id: "w5", from: "uno1:D7", to: "drv1:IN1", color: "#3b82f6" },
        { id: "w6", from: "uno1:D8", to: "drv1:IN2", color: "#22c55e" },
        { id: "w7", from: "uno1:D9", to: "drv1:IN3", color: "#eab308" },
        { id: "w8", from: "uno1:D10", to: "drv1:IN4", color: "#f97316" },
        { id: "w9", from: "uno1:D6", to: "drv1:ENB", color: "#e5e7eb" },
        // Motor outputs
        { id: "w10", from: "drv1:OUT1", to: "motorL:M+", color: "#ef4444" },
        { id: "w11", from: "drv1:OUT2", to: "motorL:M-", color: "#3b82f6" },
        { id: "w12", from: "drv1:OUT3", to: "motorR:M+", color: "#ef4444" },
        { id: "w13", from: "drv1:OUT4", to: "motorR:M-", color: "#22c55e" },
      ],
    }),
  },
  {
    id: "uno-robot-arm",
    name: "4-DOF Robotic Arm (PCA9685)",
    description: "Arduino Uno + PCA9685 I2C Servo Driver + 4-DOF Articulated Robotic Arm + 5V Supply running a pick-and-place routine.",
    create: () => ({
      version: 1,
      name: "4-DOF Robotic Arm (PCA9685)",
      parts: [
        {
          id: "uno1",
          type: "arduino-uno",
          label: "Uno R3",
          x: -6.096,
          z: 0,
          rotationY: 0,
          params: { usbPowered: true } as Params,
          sketch: UNO_ROBOT_ARM_SKETCH,
        },
        {
          id: "psu1",
          type: "dc-supply",
          label: "5V Servo PSU",
          x: -6.096,
          z: 5.588,
          rotationY: 0,
          params: { voltage: 5, maxCurrentMa: 2000, enabled: true } as Params,
          sketch: "",
        },
        {
          id: "pca1",
          type: "pca9685-driver",
          label: "PCA9685",
          x: 1.016,
          z: 4.572,
          rotationY: 0,
          params: { address: 64 } as Params,
          sketch: "",
        },
        {
          id: "arm1",
          type: "robot-arm-4dof",
          label: "4-DOF Arm",
          x: 6.096,
          z: -0.508,
          rotationY: 0,
          params: { base: 90, shoulder: 90, elbow: 90, gripper: 45 } as Params,
          sketch: "",
        },
      ],
      wires: [
        // Uno -> PCA9685 I2C & logic power
        { id: "w1", from: "uno1:5V", to: "pca1:VCC", color: "#ef4444" },
        { id: "w2", from: "uno1:GND1", to: "pca1:GND", color: "#262930" },
        { id: "w3", from: "uno1:A4", to: "pca1:SDA", color: "#3b82f6" },
        { id: "w4", from: "uno1:A5", to: "pca1:SCL", color: "#a855f7" },
        // External 5V servo rail -> PCA9685 V+/GND_V & 4-DOF Arm VCC/GND (common GND bonded via PCA9685)
        { id: "w5", from: "psu1:VCC", to: "pca1:V+", color: "#ef4444" },
        { id: "w6", from: "psu1:GND", to: "pca1:GND_V", color: "#262930" },
        { id: "w7", from: "psu1:VCC", to: "arm1:VCC", color: "#ef4444" },
        { id: "w8", from: "psu1:GND", to: "arm1:GND", color: "#262930" },
        // PCA9685 PWM channels -> 4-DOF Arm joints
        { id: "w9", from: "pca1:CH0", to: "arm1:BASE", color: "#22c55e" },
        { id: "w10", from: "pca1:CH1", to: "arm1:SHOULDER", color: "#eab308" },
        { id: "w11", from: "pca1:CH2", to: "arm1:ELBOW", color: "#f97316" },
        { id: "w12", from: "pca1:CH3", to: "arm1:GRIPPER", color: "#3b82f6" },
      ],
    }),
  },
];

export function getPresetById(id: string): CircuitProject {
  const found = PRESETS.find((p) => p.id === id) ?? PRESETS[0]!;
  return found.create();
}

export function createEmptyProject(): CircuitProject {
  return {
    version: 1,
    name: "Untitled Bench",
    parts: [],
    wires: [],
  };
}
