import React, { useRef, useState } from "react";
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
  const [menuOpen, setMenuOpen] = useState(false);
  const errorCount = electrical.diagnostics.filter((d) => d.severity === "error").length;
  const warnCount = electrical.diagnostics.filter((d) => d.severity === "warning").length;

  return (
    <header className="top-bar">
      <div className="top-bar-group top-bar-left">
        <div className="brand-mark">
          <span className="brand-dot" />
          <span className="brand-label">bench3d</span>
        </div>

        <select
          className="select top-bar-preset"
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

        <div className="seg-group desktop-only" role="group" aria-label="Interaction mode">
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

        <div className="swatch-row desktop-only" title="Wire color">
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

      <div className="top-bar-group top-bar-right">
        <button type="button" className="status-pill" onClick={onOpenElectrical}>
          <span className={`status-dot ${errorCount > 0 ? "err" : warnCount > 0 ? "warn" : "ok"}`} />
          <span className="status-text-full">
            {errorCount > 0
              ? `${errorCount} error${errorCount === 1 ? "" : "s"}`
              : warnCount > 0
              ? `${warnCount} warning${warnCount === 1 ? "" : "s"}`
              : "0 errors"}
          </span>
          <span className="status-text-short">
            {errorCount > 0 ? errorCount : warnCount > 0 ? warnCount : "OK"}
          </span>
        </button>

        <button
          type="button"
          className={`btn ${running ? "btn-danger" : "btn-primary"}`}
          onClick={onToggleRun}
        >
          {running ? "Stop" : "Run"}
        </button>

        <button type="button" className="btn btn-secondary desktop-only" onClick={onFitView} title="Fit circuit in camera view">
          Fit View
        </button>

        <button type="button" className="btn btn-secondary desktop-only" onClick={onSaveJson}>
          Save JSON
        </button>

        <button
          type="button"
          className="btn btn-secondary desktop-only"
          disabled={running}
          onClick={() => fileRef.current?.click()}
        >
          Load JSON
        </button>

        <button
          type="button"
          className="btn btn-secondary mobile-menu-trigger"
          aria-label="More actions"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((o) => !o)}
        >
          ⋯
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

      {menuOpen && (
        <>
          <div className="mobile-menu-backdrop" onClick={() => setMenuOpen(false)} />
          <div className="mobile-menu-popover" role="menu">
            <div className="mobile-menu-row">
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: 1 }}
                disabled={running}
                onClick={() => {
                  setMenuOpen(false);
                  fileRef.current?.click();
                }}
              >
                Load JSON
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ flex: 1 }}
                onClick={() => {
                  setMenuOpen(false);
                  onSaveJson();
                }}
              >
                Save JSON
              </button>
            </div>

            <button
              type="button"
              className="btn btn-secondary"
              style={{ width: "100%" }}
              onClick={() => {
                setMenuOpen(false);
                onFitView();
              }}
            >
              Fit Circuit in View
            </button>

            <div className="seg-group" style={{ width: "100%" }} role="group" aria-label="Interaction mode">
              <button
                type="button"
                className={`seg-btn ${mode === "select" ? "active" : ""}`}
                style={{ flex: 1 }}
                disabled={running}
                onClick={() => {
                  onChangeMode("select");
                  setMenuOpen(false);
                }}
              >
                Select / Move
              </button>
              <button
                type="button"
                className={`seg-btn ${mode === "wire" ? "active" : ""}`}
                style={{ flex: 1 }}
                disabled={running}
                onClick={() => {
                  onChangeMode("wire");
                  setMenuOpen(false);
                }}
              >
                Wire Mode
              </button>
            </div>

            <div>
              <div className="muted" style={{ fontSize: 11, marginBottom: 6 }}>Wire Color</div>
              <div className="swatch-row" style={{ padding: 0, justifyContent: "space-between" }}>
                {WIRE_COLORS.map((c) => (
                  <button
                    key={c.hex}
                    type="button"
                    className={`swatch swatch-lg ${wireColor === c.hex ? "active" : ""}`}
                    style={{ background: c.hex }}
                    title={c.name}
                    aria-label={`Wire color ${c.name}`}
                    onClick={() => onChangeWireColor(c.hex)}
                  />
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </header>
  );
};
