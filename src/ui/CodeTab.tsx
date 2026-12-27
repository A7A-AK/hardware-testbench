import React, { useMemo, useRef } from "react";
import { isBoardType } from "../catalog/parts";
import type { BoardRuntimeStatus, PartInstance } from "../types/circuit";

interface CodeTabProps {
  parts: PartInstance[];
  activeBoardId: string | null;
  onSelectBoard: (id: string) => void;
  onUpdateSketch: (boardId: string, sketch: string) => void;
  boardStatus: Record<string, BoardRuntimeStatus>;
  running: boolean;
}

export const CodeTab: React.FC<CodeTabProps> = ({
  parts,
  activeBoardId,
  onSelectBoard,
  onUpdateSketch,
  boardStatus,
  running,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const boards = useMemo(() => parts.filter((p) => isBoardType(p.type)), [parts]);
  const board = boards.find((b) => b.id === activeBoardId) ?? boards[0] ?? null;

  if (!board) {
    return (
      <div className="panel-card">
        <div className="panel-title">No microcontroller on bench</div>
        <div className="muted">Add an Arduino Uno R3 or ESP32 DevKit V1 from the left catalog to write and run `.ino` sketches.</div>
      </div>
    );
  }

  const lines = board.sketch.split("\n");
  const status = boardStatus[board.id];

  return (
    <>
      <div className="row-between">
        <select
          className="select"
          style={{ flex: 1 }}
          value={board.id}
          onChange={(e) => onSelectBoard(e.target.value)}
        >
          {boards.map((b) => (
            <option key={b.id} value={b.id}>
              {b.label} ({b.type === "arduino-uno" ? "5V Uno" : "3.3V ESP32"})
            </option>
          ))}
        </select>

        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={running}
          onClick={() => fileRef.current?.click()}
        >
          Upload .ino
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".ino,.cpp,.c,.txt"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const reader = new FileReader();
            reader.onload = () => {
              if (typeof reader.result === "string") onUpdateSketch(board.id, reader.result);
            };
            reader.readAsText(f);
            e.target.value = "";
          }}
        />
      </div>

      {status && (status.errors.length > 0 || status.warnings.length > 0) && (
        <div className="panel-card" style={{ borderColor: status.errors.length > 0 ? "var(--diag-error)" : "var(--diag-warn)" }}>
          {status.errors.map((err, i) => (
            <div key={`e-${i}`} className="mono" style={{ fontSize: 11.5, color: "#fca5a5" }}>
              Line {err.line}: {err.message}
            </div>
          ))}
          {status.warnings.map((w, i) => (
            <div key={`w-${i}`} className="mono" style={{ fontSize: 11.5, color: "#fde68a" }}>
              Line {w.line}: {w.message}
            </div>
          ))}
        </div>
      )}

      <div className="code-editor-wrap">
        <div ref={gutterRef} className="code-gutter" aria-hidden="true">
          {lines.map((_, i) => (
            <div key={i}>{i + 1}</div>
          ))}
        </div>
        <textarea
          className="code-textarea"
          spellCheck={false}
          readOnly={running}
          value={board.sketch}
          onScroll={(e) => {
            if (gutterRef.current) {
              gutterRef.current.scrollTop = e.currentTarget.scrollTop;
            }
          }}
          onChange={(e) => onUpdateSketch(board.id, e.target.value)}
        />
      </div>

      <div className="muted" style={{ fontSize: 11.5 }}>
        {running
          ? "Sketch locked while simulation is running. Click Stop to edit."
          : "Built-in runner supports setup()/loop(), GPIO, PWM, ADC, Servo, DHT22, SSD1306 OLED, and ESP32 Wi-Fi / Bluetooth."}
      </div>
    </>
  );
};
