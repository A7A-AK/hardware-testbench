import React, { useState } from "react";
import type { ElectricalDiagnostic, ElectricalReport } from "../types/circuit";

interface ElectricalTabProps {
  electrical: ElectricalReport;
  focusedDiagId: string | null;
  onFocusDiagnostic: (diag: ElectricalDiagnostic | null) => void;
}

export const ElectricalTab: React.FC<ElectricalTabProps> = ({
  electrical,
  focusedDiagId,
  onFocusDiagnostic,
}) => {
  const [showNets, setShowNets] = useState(false);
  const errors = electrical.diagnostics.filter((d) => d.severity === "error");
  const warnings = electrical.diagnostics.filter((d) => d.severity === "warning");
  const boards = Object.values(electrical.boardPower);

  return (
    <>
      <div className="panel-card">
        <div className="panel-card-header">
          <span className="panel-title">Electrical Rules Check</span>
          <span className="mono" style={{ fontSize: 12, color: errors.length > 0 ? "var(--diag-error)" : warnings.length > 0 ? "var(--diag-warn)" : "var(--success)" }}>
            {errors.length === 0 && warnings.length === 0
              ? "PASS · 0 issues"
              : `${errors.length} error${errors.length === 1 ? "" : "s"}, ${warnings.length} warning${warnings.length === 1 ? "" : "s"}`}
          </span>
        </div>

        {boards.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {boards.map((b) => (
              <div key={b.boardId} className="row-between" style={{ fontSize: 12 }}>
                <span>
                  {b.label}{" "}
                  <span className="muted mono">({b.powered ? b.source.toUpperCase() : "OFF"})</span>
                </span>
                <span className="mono" style={{ color: b.gpioCurrentMa > b.maxGpioCurrentMa ? "var(--diag-warn)" : "var(--ink-muted)" }}>
                  {b.gpioCurrentMa} mA GPIO
                  {b.radioCurrentMa > 0 ? ` + ${b.radioCurrentMa} mA radio` : ""}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {electrical.diagnostics.length === 0 ? (
        <div className="panel-card">
          <div className="muted">
            No shorts, over-voltages, reverse polarities, or missing grounds detected.
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {electrical.diagnostics.map((d) => {
            const active = focusedDiagId === d.id;
            return (
              <button
                key={d.id}
                type="button"
                className={`diag-card ${d.severity}`}
                style={active ? { borderColor: d.severity === "error" ? "var(--diag-error)" : "var(--diag-warn)" } : undefined}
                onClick={() => onFocusDiagnostic(active ? null : d)}
              >
                <div className="row-between">
                  <span className={`diag-code ${d.severity}`}>{d.code}</span>
                  <span className="muted" style={{ fontSize: 11 }}>
                    {active ? "Highlighted" : "Focus in 3D"}
                  </span>
                </div>
                <div style={{ fontWeight: 500, color: "var(--ink)" }}>{d.title}</div>
                <div className="muted" style={{ fontSize: 12 }}>
                  {d.detail}
                </div>
                <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                  Fix: {d.fixHint}
                </div>
              </button>
            );
          })}
        </div>
      )}

      <div className="panel-card">
        <div className="panel-card-header">
          <span className="panel-title">Net Voltages ({electrical.nets.length})</span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setShowNets((s) => !s)}
          >
            {showNets ? "Hide" : "Show"}
          </button>
        </div>

        {showNets && (
          <table className="kv-table">
            <thead>
              <tr>
                <th>Net</th>
                <th>Voltage</th>
                <th>Pins</th>
              </tr>
            </thead>
            <tbody>
              {electrical.nets.map((n) => (
                <tr key={n.id}>
                  <td>{n.label}</td>
                  <td style={{ color: n.shorted ? "var(--diag-error)" : "var(--ink-muted)" }}>
                    {n.shorted
                      ? "SHORT"
                      : n.voltage !== null
                      ? `${n.voltage.toFixed(2)} V`
                      : "Float"}
                  </td>
                  <td className="muted">{n.pinKeys.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
};
