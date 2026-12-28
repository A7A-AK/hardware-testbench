import React from "react";
import { isBoardType, WIRE_COLORS } from "../catalog/parts";
import type { ElectricalReport, PartInstance, WireConnection } from "../types/circuit";

interface SelectionBarProps {
  running: boolean;
  selectedPart: PartInstance | null;
  selectedWire: WireConnection | null;
  electrical: ElectricalReport;
  onRotatePart: (id: string) => void;
  onDeletePart: (id: string) => void;
  onUpdatePartParam: (id: string, key: string, value: string | number | boolean) => void;
  onUpdateWireColor: (id: string, color: string) => void;
  onDeleteWire: (id: string) => void;
}

const RESISTOR_PRESETS = [100, 220, 330, 1000, 2000, 4700, 10000];
const LED_COLORS = ["red", "green", "blue", "yellow", "white"];
const PSU_VOLTAGES = [3.3, 5, 9, 12];

export const SelectionBar: React.FC<SelectionBarProps> = ({
  running,
  selectedPart,
  selectedWire,
  electrical,
  onRotatePart,
  onDeletePart,
  onUpdatePartParam,
  onUpdateWireColor,
  onDeleteWire,
}) => {
  if (!selectedPart && !selectedWire) return null;

  if (selectedWire) {
    const netV = electrical.pinVoltages[selectedWire.from];
    return (
      <div className="selection-bar">
        <span className="selection-title">Wire</span>
        <span className="selection-meta">
          {selectedWire.from} → {selectedWire.to}
        </span>
        <span className="selection-meta">
          {netV !== null && netV !== undefined ? `${netV.toFixed(2)} V` : "Floating"}
        </span>
        <div className="swatch-row">
          {WIRE_COLORS.map((c) => (
            <button
              key={c.hex}
              type="button"
              disabled={running}
              className={`swatch ${selectedWire.color === c.hex ? "active" : ""}`}
              style={{ background: c.hex }}
              onClick={() => onUpdateWireColor(selectedWire.id, c.hex)}
            />
          ))}
        </div>
        <button
          type="button"
          className="btn btn-danger btn-sm"
          disabled={running}
          onClick={() => onDeleteWire(selectedWire.id)}
        >
          Delete
        </button>
      </div>
    );
  }

  const p = selectedPart!;
  return (
    <div className="selection-bar">
      <span className="selection-title">{p.label}</span>
      <span className="selection-meta">{p.type}</span>

      {isBoardType(p.type) && (
        <label className="row" style={{ fontSize: 12 }}>
          <input
            type="checkbox"
            disabled={running}
            checked={p.params.usbPowered !== false}
            onChange={(e) => onUpdatePartParam(p.id, "usbPowered", e.target.checked)}
          />
          <span>USB Powered</span>
        </label>
      )}

      {p.type === "resistor" && (
        <div className="row">
          <select
            className="select"
            disabled={running}
            value={RESISTOR_PRESETS.includes(Number(p.params.ohms)) ? Number(p.params.ohms) : "custom"}
            onChange={(e) => {
              if (e.target.value !== "custom") {
                onUpdatePartParam(p.id, "ohms", Number(e.target.value));
              }
            }}
          >
            {RESISTOR_PRESETS.map((v) => (
              <option key={v} value={v}>
                {v >= 1000 ? `${v / 1000} kΩ` : `${v} Ω`}
              </option>
            ))}
            <option value="custom">Custom</option>
          </select>
          <input
            className="input mono"
            style={{ width: 74 }}
            type="number"
            min={1}
            max={1000000}
            disabled={running}
            value={Number(p.params.ohms ?? 220)}
            onChange={(e) => onUpdatePartParam(p.id, "ohms", Math.max(1, Number(e.target.value) || 220))}
          />
        </div>
      )}

      {p.type === "led" && (
        <select
          className="select"
          disabled={running}
          value={String(p.params.color ?? "red")}
          onChange={(e) => onUpdatePartParam(p.id, "color", e.target.value)}
        >
          {LED_COLORS.map((c) => (
            <option key={c} value={c}>
              {c.charAt(0).toUpperCase() + c.slice(1)} LED
            </option>
          ))}
        </select>
      )}

      {p.type === "potentiometer" && (
        <div className="row">
          <span className="muted" style={{ fontSize: 11.5 }}>Total Ω</span>
          <select
            className="select"
            disabled={running}
            value={Number(p.params.ohms ?? 10000)}
            onChange={(e) => onUpdatePartParam(p.id, "ohms", Number(e.target.value))}
          >
            {[1000, 5000, 10000, 50000, 100000].map((v) => (
              <option key={v} value={v}>
                {v / 1000} kΩ
              </option>
            ))}
          </select>
        </div>
      )}

      {p.type === "l298n-driver" && (
        <div className="row" style={{ fontSize: 12 }}>
          <label className="row" style={{ gap: 4 }}>
            <input
              type="checkbox"
              disabled={running}
              checked={p.params.enaJumper !== false}
              onChange={(e) => onUpdatePartParam(p.id, "enaJumper", e.target.checked)}
            />
            <span>ENA Jumper</span>
          </label>
          <label className="row" style={{ gap: 4 }}>
            <input
              type="checkbox"
              disabled={running}
              checked={p.params.enbJumper !== false}
              onChange={(e) => onUpdatePartParam(p.id, "enbJumper", e.target.checked)}
            />
            <span>ENB Jumper</span>
          </label>
          <label className="row" style={{ gap: 4 }}>
            <input
              type="checkbox"
              disabled={running}
              checked={p.params.reg5vEnabled !== false}
              onChange={(e) => onUpdatePartParam(p.id, "reg5vEnabled", e.target.checked)}
            />
            <span>5V Reg</span>
          </label>
        </div>
      )}

      {p.type === "dc-supply" && (
        <div className="row">
          <select
            className="select"
            disabled={running}
            value={Number(p.params.voltage ?? 5)}
            onChange={(e) => onUpdatePartParam(p.id, "voltage", Number(e.target.value))}
          >
            {PSU_VOLTAGES.map((v) => (
              <option key={v} value={v}>
                {v} V DC
              </option>
            ))}
          </select>
          <input
            className="input mono"
            style={{ width: 76 }}
            type="number"
            min={50}
            max={5000}
            step={50}
            disabled={running}
            title="Current limit (mA)"
            value={Number(p.params.maxCurrentMa ?? 1000)}
            onChange={(e) =>
              onUpdatePartParam(p.id, "maxCurrentMa", Math.max(50, Number(e.target.value) || 1000))
            }
          />
          <span className="muted mono" style={{ fontSize: 11 }}>mA</span>
        </div>
      )}

      <button
        type="button"
        className="btn btn-secondary btn-sm"
        disabled={running}
        onClick={() => onRotatePart(p.id)}
      >
        Rotate 90° (R)
      </button>

      <button
        type="button"
        className="btn btn-danger btn-sm"
        disabled={running}
        onClick={() => onDeletePart(p.id)}
      >
        Delete
      </button>
    </div>
  );
};
