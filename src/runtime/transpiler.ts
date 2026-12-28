import type { SketchMessage } from "../types/circuit";

export interface TranspileResult {
  ok: boolean;
  code: string;
  errors: SketchMessage[];
  warnings: SketchMessage[];
}

const SUPPORTED_HEADERS = new Set([
  "Arduino.h",
  "Servo.h",
  "Wire.h",
  "Adafruit_SSD1306.h",
  "Adafruit_GFX.h",
  "Adafruit_PWMServoDriver.h",
  "DHT.h",
  "WiFi.h",
  "WebServer.h",
  "HTTPClient.h",
  "BluetoothSerial.h",
  "BLEDevice.h",
  "BLEServer.h",
  "BLEUtils.h",
]);

const ESP32_ONLY_HEADERS = new Set([
  "WiFi.h",
  "WebServer.h",
  "HTTPClient.h",
  "BluetoothSerial.h",
  "BLEDevice.h",
  "BLEServer.h",
  "BLEUtils.h",
]);

const ESP32_ONLY_IDENTIFIERS = [
  "WiFi",
  "WebServer",
  "HTTPClient",
  "BluetoothSerial",
  "BLEDevice",
  "BLEServer",
  "BLEService",
  "BLECharacteristic",
];

function stripCommentsPreserveLines(src: string): string {
  let out = "";
  let i = 0;
  let inStr: string | null = null;
  while (i < src.length) {
    const ch = src[i]!;
    const next = src[i + 1] ?? "";
    if (inStr) {
      out += ch;
      if (ch === "\\" && i + 1 < src.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === inStr) inStr = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] === "\n") out += "\n";
        i++;
      }
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function maskStrings(src: string): { masked: string; strings: string[] } {
  const strings: string[] = [];
  let out = "";
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let lit = ch;
      i++;
      while (i < src.length) {
        const c = src[i]!;
        lit += c;
        if (c === "\\" && i + 1 < src.length) {
          lit += src[i + 1]!;
          i += 2;
          continue;
        }
        i++;
        if (c === quote) break;
      }
      const token = `__STR_${strings.length}__`;
      strings.push(lit);
      out += token;
      continue;
    }
    out += ch;
    i++;
  }
  return { masked: out, strings };
}

function unmaskStrings(src: string, strings: string[]): string {
  return src.replace(/__STR_(\d+)__/g, (_, idx) => strings[Number(idx)] ?? '""');
}

function injectLoopYields(code: string): string {
  // Inject `await __yield();` into every braced, empty (`while(true);`), or single-statement for/while/do loop
  let result = "";
  let i = 0;
  let pendingDoWhile = 0;
  let braceDepth = 0;
  const doBraceDepths: number[] = [];

  while (i < code.length) {
    const ch = code[i]!;
    if (ch === "{") {
      braceDepth++;
      result += ch;
      i++;
      continue;
    }
    if (ch === "}") {
      braceDepth--;
      result += ch;
      i++;
      if (doBraceDepths.length > 0 && doBraceDepths[doBraceDepths.length - 1] === braceDepth) {
        doBraceDepths.pop();
        pendingDoWhile++;
      }
      continue;
    }

    const slice = code.slice(i);
    const doMatch = slice.match(/^do\s*\{/);
    if (doMatch && (i === 0 || !/\w/.test(code[i - 1]!))) {
      doBraceDepths.push(braceDepth);
      braceDepth++;
      result += doMatch[0] + " await __yield(); ";
      i += doMatch[0].length;
      continue;
    }

    const loopMatch = slice.match(/^(for|while)\s*\(/);
    if (loopMatch && (i === 0 || !/\w/.test(code[i - 1]!))) {
      const kw = loopMatch[1]!;
      const kwLen = loopMatch[0].length;
      result += loopMatch[0];
      i += kwLen;
      let depth = 1;
      while (i < code.length && depth > 0) {
        const c = code[i]!;
        if (c === "(") depth++;
        else if (c === ")") depth--;
        result += c;
        i++;
      }
      // Trailing `while (...)` of a `do { ... } while (...);` statement must not be wrapped
      if (kw === "while" && pendingDoWhile > 0) {
        pendingDoWhile--;
        continue;
      }
      let ws = "";
      while (i < code.length && /\s/.test(code[i]!)) {
        ws += code[i]!;
        i++;
      }
      if (code[i] === "{") {
        braceDepth++;
        result += ws + "{ await __yield(); ";
        i++;
      } else if (code[i] === ";") {
        result += ws + "{ await __yield(); }";
        i++;
      } else {
        // Single-statement braceless loop: wrap statement up to terminating semicolon at paren-depth 0
        let stmt = "";
        let pDepth = 0;
        while (i < code.length) {
          const sc = code[i]!;
          stmt += sc;
          i++;
          if (sc === "(") pDepth++;
          else if (sc === ")") pDepth--;
          else if (sc === ";" && pDepth <= 0) break;
        }
        result += ws + `{ await __yield(); ${stmt} }`;
      }
      continue;
    }
    result += ch;
    i++;
  }
  return result;
}

const AsyncFunctionCtor = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...fnArgs: unknown[]) => Promise<unknown>;

export function transpileIno(
  source: string,
  boardType: "arduino-uno" | "esp32-devkit"
): TranspileResult {
  const errors: SketchMessage[] = [];
  const warnings: SketchMessage[] = [];

  const noComments = stripCommentsPreserveLines(source);
  const rawLines = noComments.split(/\r?\n/);
  const defines = new Map<string, string>();
  const processedLines: string[] = [];

  for (let idx = 0; idx < rawLines.length; idx++) {
    const lineNo = idx + 1;
    const line = rawLines[idx]!;
    const trimmed = line.trim();

    const incMatch = trimmed.match(/^#include\s*[<"]([^>"]+)[>"]/);
    if (incMatch) {
      const header = incMatch[1]!;
      if (boardType === "arduino-uno" && ESP32_ONLY_HEADERS.has(header)) {
        errors.push({
          line: lineNo,
          message: `Arduino Uno has no onboard Wi-Fi or Bluetooth radio (#include <${header}> requires ESP32 DevKit V1).`,
        });
      } else if (!SUPPORTED_HEADERS.has(header)) {
        warnings.push({
          line: lineNo,
          message: `Unsupported library <${header}> ignored by built-in sketch runner.`,
        });
      }
      processedLines.push("");
      continue;
    }

    const defMatch = trimmed.match(/^#define\s+([A-Za-z_]\w*)(?:\s+(.*))?$/);
    if (defMatch) {
      defines.set(defMatch[1]!, (defMatch[2] ?? "true").trim());
      processedLines.push("");
      continue;
    }

    if (trimmed.startsWith("#")) {
      processedLines.push("");
      continue;
    }

    processedLines.push(line);
  }

  let body = processedLines.join("\n");
  const { masked, strings } = maskStrings(body);
  body = masked;

  // Expand #define macros BEFORE checking ESP32-only identifiers so `#define NET WiFi` cannot bypass the Uno guard
  for (const [macro, replacement] of defines.entries()) {
    body = body.replace(new RegExp(`\\b${macro}\\b`, "g"), replacement);
  }

  // Check ESP32-only radio identifiers on Arduino Uno even without #include
  if (boardType === "arduino-uno" && errors.length === 0) {
    const bodyLines = body.split("\n");
    for (let i = 0; i < bodyLines.length; i++) {
      for (const ident of ESP32_ONLY_IDENTIFIERS) {
        if (new RegExp(`\\b${ident}\\b`).test(bodyLines[i]!)) {
          errors.push({
            line: i + 1,
            message: `Arduino Uno has no onboard Wi-Fi or Bluetooth radio ('${ident}' requires ESP32 DevKit V1).`,
          });
          break;
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, code: "", errors, warnings };
  }

  // Replace C++ pointer member access `->` with `.`
  body = body.replace(/->/g, ".");

  // Hardware peripheral object instantiations
  body = body.replace(
    /\bServo\s+(\w+)\s*\[\s*(\d+)\s*\]\s*;/g,
    "const $1 = Array.from({ length: $2 }, () => __hw.createServo());"
  );
  body = body.replace(
    /\bServo\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*;/g,
    (_m, list: string) =>
      list
        .split(",")
        .map((n) => `const ${n.trim()} = __hw.createServo();`)
        .join(" ")
  );
  body = body.replace(
    /\bAdafruit_PWMServoDriver\s+(\w+)\s*=\s*Adafruit_PWMServoDriver\s*\(([^)]*)\)\s*;/g,
    "const $1 = __hw.createPCA9685($2);"
  );
  body = body.replace(
    /\bAdafruit_PWMServoDriver\s+(\w+)\s*\(([^)]*)\)\s*;/g,
    "const $1 = __hw.createPCA9685($2);"
  );
  body = body.replace(
    /\bAdafruit_PWMServoDriver\s+(\w+)\s*;/g,
    "const $1 = __hw.createPCA9685();"
  );
  body = body.replace(/\bDHT\s+(\w+)\s*\(([^)]*)\)\s*;/g, "const $1 = __hw.createDHT($2);");
  body = body.replace(/\bAdafruit_SSD1306\s+(\w+)\s*\(([^)]*)\)\s*;/g, "const $1 = __hw.createSSD1306($2);");
  body = body.replace(/\bWebServer\s+(\w+)\s*\(([^)]*)\)\s*;/g, "const $1 = __hw.createWebServer($2);");
  body = body.replace(/\bHTTPClient\s+(\w+)\s*;/g, "const $1 = __hw.createHTTPClient();");
  body = body.replace(/\bBluetoothSerial\s+(\w+)\s*;/g, "const $1 = __hw.createBluetoothSerial();");

  // Pointer types like BLEServer* pServer = ...
  body = body.replace(/\b(?:BLEServer|BLEService|BLECharacteristic|BLEAdvertising)\s*\*\s*(\w+)/g, "let $1");

  // Collect and rewrite C++ function definitions
  const typePattern = "(?:const\\s+)?(?:unsigned\\s+long|unsigned\\s+int|long|int|float|double|bool|boolean|byte|char|String|void)";
  const userFnNames = new Set<string>();
  const fnRegex = new RegExp(`\\b${typePattern}\\s+(\\w+)\\s*\\(([^)]*)\\)\\s*\\{`, "g");
  body = body.replace(fnRegex, (_m, fnName: string, rawParams: string) => {
    if (fnName !== "setup" && fnName !== "loop") {
      userFnNames.add(fnName);
    }
    const cleanedParams = rawParams
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p.length > 0 && p !== "void")
      .map((p) => {
        const parts = p.replace(/&|\*/g, " ").trim().split(/\s+/);
        return parts[parts.length - 1]!;
      })
      .join(", ");
    return `async function ${fnName}(${cleanedParams}) {`;
  });

  // Typed 1D array declarations: int pins[3] = {1, 2, 3};
  body = body.replace(
    /\b(const\s+)?(?:unsigned\s+long|unsigned\s+int|long|int|float|double|bool|boolean|byte|char|String)\s+(\w+)\s*\[\s*\d*\s*\]\s*=\s*\{([^}]*)\}\s*;/g,
    (_m, isConst: string | undefined, name: string, items: string) =>
      `${isConst ? "const" : "let"} ${name} = [${items}];`
  );

  // Typed scalar declarations (supports const, unsigned long, etc.)
  body = body.replace(
    /\b(const\s+)?(?:unsigned\s+long|unsigned\s+int|long|int|float|double|bool|boolean|byte|char|String)\s+(\w+)\s*(?=[=;,)])/g,
    (_m, isConst: string | undefined, name: string) => `${isConst ? "const" : "let"} ${name} `
  );

  // Common Arduino String method adapters (handles chained calls like clean.substring(6).toInt() or server.arg("angle").toInt())
  const chainExpr = "([A-Za-z_]\\w*(?:\\([^()]*\\))?(?:\\.[A-Za-z_]\\w*(?:\\([^()]*\\))?)*)";
  body = body.replace(new RegExp(`${chainExpr}\\.toInt\\(\\)`, "g"), "parseInt($1, 10)");
  body = body.replace(new RegExp(`${chainExpr}\\.toFloat\\(\\)`, "g"), "parseFloat($1)");
  body = body.replace(new RegExp(`${chainExpr}\\.length\\(\\)`, "g"), "$1.length");
  body = body.replace(new RegExp(`${chainExpr}\\.equals\\(([^)]+)\\)`, "g"), "($1 === $2)");

  // C-style numeric casts `(float)x`, `(int)x`, `(int)(a / b)`
  const castOperand = "(\\([^()]*\\)|[A-Za-z_]\\w*(?:\\([^()]*\\))?(?:\\.[A-Za-z_]\\w*(?:\\([^()]*\\))?)*|\\d+(?:\\.\\d+)?)";
  body = body.replace(new RegExp(`\\(\\s*(?:float|double|long|unsigned\\s+long)\\s*\\)\\s*${castOperand}`, "g"), "Number($1)");
  body = body.replace(new RegExp(`\\(\\s*int\\s*\\)\\s*${castOperand}`, "g"), "Math.trunc($1)");

  // Async hardware calls
  body = body.replace(/\bdelay\s*\(/g, "await __hw.delay(");
  body = body.replace(/\bdelayMicroseconds\s*\(/g, "await __hw.delayMicroseconds(");
  body = body.replace(/\b(\w+)\.(GET|POST)\s*\(/g, "await $1.$2(");

  // Await calls to user-defined async functions (only when called directly, not passed as callback refs)
  for (const fn of userFnNames) {
    body = body.replace(
      new RegExp(`(?<!function\\s+)(?<!\\.)\\b${fn}\\s*\\(`, "g"),
      `await ${fn}(`
    );
  }

  // Inject cooperative yields in loops
  body = injectLoopYields(body);

  // Restore string literals
  const finalBody = unmaskStrings(body, strings);

  const wrapped = `
const {
  HIGH, LOW, INPUT, OUTPUT, INPUT_PULLUP, LED_BUILTIN,
  A0, A1, A2, A3, A4, A5,
  SSD1306_SWITCHCAPVCC, WHITE, BLACK, DHT22,
  WIFI_STA, WIFI_AP, WIFI_AP_STA, WL_CONNECTED, WL_DISCONNECTED, WL_CONNECT_FAILED,
  pinMode, digitalWrite, digitalRead, analogRead, analogWrite,
  ledcAttach, ledcWrite, tone, noTone, pulseIn,
  millis, micros, map, constrain, min, max, abs, random,
  Serial, Wire, WiFi, BLEDevice
} = __hw;
${finalBody}
return {
  setup: typeof setup === "function" ? setup : null,
  loop: typeof loop === "function" ? loop : null,
};
`;

  // Validate syntax up-front with line mapping
  try {
    new AsyncFunctionCtor("__hw", "__yield", wrapped);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Syntax error in sketch";
    errors.push({ line: 1, message: `Sketch syntax error: ${msg}` });
    return { ok: false, code: wrapped, errors, warnings };
  }

  return { ok: true, code: wrapped, errors, warnings };
}

export function compileTranspiledSketch(
  code: string
): (__hw: unknown, __yield: () => Promise<void>) => Promise<{ setup: (() => Promise<void>) | null; loop: (() => Promise<void>) | null }> {
  return new AsyncFunctionCtor("__hw", "__yield", code) as (
    __hw: unknown,
    __yield: () => Promise<void>
  ) => Promise<{ setup: (() => Promise<void>) | null; loop: (() => Promise<void>) | null }>;
}
