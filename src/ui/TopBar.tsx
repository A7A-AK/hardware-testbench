import React, { useRef } from "react";
import { WIRE_COLORS } from "../catalog/parts";
import { PRESETS } from "../examples/presets";
import type { ElectricalReport } from "../types/circuit";
import type { InteractionMode } from "../viewport/workbench-viewport";

interface TopBarProps {
  presetId: string;
  onSelectPreset: (id: string) => void;
  mode: InteractionMode;
  onChangeMode: (mode: InteractionMode) => void;
  wireColor: string;
  onChangeWireColor: (hex: string) => void;
  electrical: ElectricalReport;
  onOpenElectrical: () => void;
  running: boolean;
  onToggleRun: () => void;
  onFitView: () => void;
  onSaveJson: () => void;
  onLoadJson: (raw: string) => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  presetId,
  onSelectPreset,
  mode,
  onChangeMode,
  wireColor,
  onChangeWireColor,
  electrical,
  onOpenElectrical,
  running,
  onToggleRun,
  onFitView,
  onSaveJson,
  onLoadJson,
}) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const errorCount = electrical.diagnostics.filter((d) => d.severity === "error").length;
  const warnCount = electrical.diagnostics.filter((d) => d.severity === "warning").length;

  return (
    <header className="top-bar">
      <div className="top-bar-group">
        <div className="brand-mark">
          <span className="brand-dot" />
          <span>bench3d</span>
        </div>

        <select
          className="select"
          aria-label="Circuit preset"
          value={presetId}
          disabled={running}
          onChange={(e) => onSelectPreset(e.target.value)}
        >
          {PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          <option value="empty">Empty Bench</option>
        </select>

        <div className="seg-group" role="group" aria-label="Interaction mode">
          <button
            type="button"
            className={`seg-btn ${mode === "select" ? "active" : ""}`}
            disabled={running}
            onClick={() => onChangeMode("select")}
          >
            Select / Move
          </button>
          <button
            type="button"
            className={`seg-btn ${mode === "wire" ? "active" : ""}`}
            disabled={running}
            onClick={() => onChangeMode("wire")}
          >
            Wire (W)
          </button>
        </div>

        <div className="swatch-row" title="Wire color">
          {WIRE_COLORS.map((c) => (
            <button
              key={c.hex}
              type="button"
              className={`swatch ${wireColor === c.hex ? "active" : ""}`}
              style={{ background: c.hex }}
              title={c.name}
              aria-label={`Wire color ${c.name}`}
              onClick={() => onChangeWireColor(c.hex)}
            />
          ))}
        </div>
      </div>

      <div className="top-bar-group">
        <button type="button" className="status-pill" onClick={onOpenElectrical}>
          <span className={`status-dot ${errorCount > 0 ? "err" : warnCount > 0 ? "warn" : "ok"}`} />
          <span>
            {errorCount > 0
              ? `${errorCount} error${errorCount === 1 ? "" : "s"}`
              : warnCount > 0
              ? `${warnCount} warning${warnCount === 1 ? "" : "s"}`
              : "0 errors"}
          </span>
        </button>

        <button
          type="button"
          className={`btn ${running ? "btn-danger" : "btn-primary"}`}
          onClick={onToggleRun}
        >
          {running ? "Stop" : "Run"}
        </button>

        <button type="button" className="btn btn-secondary" onClick={onFitView} title="Fit circuit in camera view">
          Fit View
        </button>

        <button type="button" className="btn btn-secondary" onClick={onSaveJson}>
          Save JSON
        </button>

        <button
          type="button"
          className="btn btn-secondary"
          disabled={running}
          onClick={() => fileRef.current?.click()}
        >
          Load JSON
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
              if (typeof reader.result === "string") onLoadJson(reader.result);
            };
            reader.readAsText(file);
            e.target.value = "";
          }}
        />
      </div>
    </header>
  );
};
