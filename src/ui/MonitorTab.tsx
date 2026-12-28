import React, { useMemo, useState } from "react";
import { isBoardType } from "../catalog/parts";
import type { PartInstance, SimulationSnapshot } from "../types/circuit";

interface MonitorTabProps {
  parts: PartInstance[];
  sim: SimulationSnapshot | null;
  running: boolean;
  buzzerMuted: boolean;
  onToggleBuzzerMute: () => void;
  onClearSerial: () => void;
  onButtonChange: (partId: string, pressed: boolean) => void;
  onPotChange: (partId: string, pos: number) => void;
  onSensorChange: (partId: string, key: string, value: number) => void;
  onResetBoard: (boardId: string) => void;
  onToggleSupply: (partId: string) => void;
}

export const MonitorTab: React.FC<MonitorTabProps> = ({
  parts,
  sim,
  running,
  buzzerMuted,
  onToggleBuzzerMute,
  onClearSerial,
  onButtonChange,
  onPotChange,
  onSensorChange,
  onResetBoard,
  onToggleSupply,
}) => {
  const [boardFilter, setBoardFilter] = useState<string>("all");
  const [holdingButtonId, setHoldingButtonId] = useState<string | null>(null);
  const boards = useMemo(() => parts.filter((p) => isBoardType(p.type)), [parts]);
  const supplies = useMemo(() => parts.filter((p) => p.type === "dc-supply"), [parts]);
  const buttons = useMemo(() => parts.filter((p) => p.type === "push-button"), [parts]);
  const pots = useMemo(() => parts.filter((p) => p.type === "potentiometer"), [parts]);
  const ultrasonics = useMemo(() => parts.filter((p) => p.type === "hc-sr04"), [parts]);
  const dhts = useMemo(() => parts.filter((p) => p.type === "dht22"), [parts]);
  const buzzers = useMemo(() => parts.filter((p) => p.type === "buzzer"), [parts]);
  const motors = useMemo(() => parts.filter((p) => p.type === "dc-motor-wheel"), [parts]);
  const servos = useMemo(() => parts.filter((p) => p.type === "servo-sg90" || p.type === "servo-mg996r"), [parts]);
  const arms = useMemo(() => parts.filter((p) => p.type === "robot-arm-4dof"), [parts]);

  const logs = useMemo(() => {
    const all = sim?.serialLogs ?? [];
    if (boardFilter === "all") return all;
    return all.filter((l) => l.boardId === boardFilter);
  }, [sim, boardFilter]);

  return (
    <>
      <div className="panel-card">
        <div className="panel-card-header">
          <span className="panel-title">Serial Monitor</span>
          <div className="row">
            {boards.length > 1 && (
              <select
                className="select"
                style={{ height: 26, fontSize: 11.5 }}
                value={boardFilter}
                onChange={(e) => setBoardFilter(e.target.value)}
              >
                <option value="all">All boards</option>
                {boards.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.label}
                  </option>
                ))}
              </select>
            )}
            <button type="button" className="btn btn-secondary btn-sm" onClick={onClearSerial}>
              Clear
            </button>
          </div>
        </div>

        <div className="console-box">
          {logs.length === 0 ? (
            <span className="muted">
              {running ? "Waiting for Serial.println()..." : "Click Run to stream Serial output."}
            </span>
          ) : (
            logs.map((l) => (
              <div key={l.id}>
                <span className="muted">
                  [{String(l.timestampMs).padStart(5, "0")}ms]
                  {boards.length > 1 ? ` [${l.boardLabel}]` : ""}{" "}
                </span>
                <span>{l.text}</span>
              </div>
            ))
          )}
        </div>
      </div>

      {motors.length > 0 && (
        <div className="panel-card">
          <div className="panel-title">DC Geared Motors</div>
          {motors.map((m) => {
            const rpm = sim?.motorSpeeds[m.id] ?? 0;
            const st = sim?.electrical.componentStates[m.id];
            const dir = rpm > 0 ? "FWD" : rpm < 0 ? "REV" : "STOP";
            return (
              <div key={m.id} className="row-between" style={{ fontSize: 12 }}>
                <span>{m.label}</span>
                <span className="mono muted">
                  {dir} {Math.abs(rpm)} RPM · {(st?.vccVoltage ?? 0).toFixed(1)}V · {(st?.currentMa ?? 0).toFixed(0)}mA
                </span>
              </div>
            );
          })}
        </div>
      )}

      {(servos.length > 0 || arms.length > 0) && (
        <div className="panel-card">
          <div className="panel-title">Servos &amp; Robotic Arms</div>
          {servos.map((sv) => {
            const deg = sim?.servoAngles[sv.id] ?? Number(sv.params.angle ?? 90);
            return (
              <div key={sv.id} className="row-between" style={{ fontSize: 12 }}>
                <span>{sv.label}</span>
                <span className="mono">{deg}°</span>
              </div>
            );
          })}
          {arms.map((arm) => {
            const j = sim?.armJoints[arm.id] ?? {
              base: Number(arm.params.base ?? 90),
              shoulder: Number(arm.params.shoulder ?? 90),
              elbow: Number(arm.params.elbow ?? 90),
              gripper: Number(arm.params.gripper ?? 45),
            };
            return (
              <div key={arm.id} style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
                <div className="row-between">
                  <span>{arm.label}</span>
                  <span className="mono muted">
                    B:{j.base}° S:{j.shoulder}° E:{j.elbow}° G:{j.gripper}°
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {buzzers.length > 0 && (
        <div className="panel-card">
          <div className="panel-card-header">
            <span className="panel-title">Piezo Buzzer Audio</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={onToggleBuzzerMute}>
              {buzzerMuted ? "Unmute Audio" : "Mute Audio"}
            </button>
          </div>
          {buzzers.map((b) => {
            const hz = sim?.buzzerFreqHz[b.id] ?? 0;
            return (
              <div key={b.id} className="row-between" style={{ fontSize: 12 }}>
                <span>{b.label}</span>
                <span className="mono muted">{hz > 0 ? `${hz} Hz` : "Silent"}</span>
              </div>
            );
          })}
        </div>
      )}

      {(boards.length > 0 || supplies.length > 0) && (
        <div className="panel-card">
          <div className="panel-title">Board Reset &amp; Power Controls</div>
          {boards.map((b) => (
            <div key={b.id} className="row-between" style={{ fontSize: 12 }}>
              <span>{b.label}</span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={!running}
                onClick={() => onResetBoard(b.id)}
              >
                Reset
              </button>
            </div>
          ))}
          {supplies.map((s) => {
            const on = sim?.supplyEnabled[s.id] ?? s.params.enabled !== false;
            return (
              <div key={s.id} className="row-between" style={{ fontSize: 12 }}>
                <span>
                  {s.label} <span className="mono muted">({Number(s.params.voltage ?? 5)}V)</span>
                </span>
                <button
                  type="button"
                  className={`btn btn-sm ${on ? "btn-primary" : "btn-secondary"}`}
                  onClick={() => onToggleSupply(s.id)}
                >
                  {on ? "Output ON" : "Output OFF"}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {buttons.length > 0 && (
        <div className="panel-card">
          <div className="panel-title">Push Buttons</div>
          {buttons.map((btn) => {
            const pressed = Boolean(sim?.pressedButtons[btn.id]);
            return (
              <div key={btn.id} className="row-between">
                <span>{btn.label}</span>
                <div className="row">
                  <button
                    type="button"
                    className={`btn btn-sm ${pressed ? "btn-primary" : "btn-secondary"}`}
                    disabled={!running}
                    onPointerDown={() => {
                      setHoldingButtonId(btn.id);
                      onButtonChange(btn.id, true);
                    }}
                    onPointerUp={() => {
                      if (holdingButtonId === btn.id) {
                        setHoldingButtonId(null);
                        onButtonChange(btn.id, false);
                      }
                    }}
                    onPointerLeave={() => {
                      if (holdingButtonId === btn.id) {
                        setHoldingButtonId(null);
                        onButtonChange(btn.id, false);
                      }
                    }}
                  >
                    Hold
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={!running}
                    onClick={() => {
                      setHoldingButtonId(null);
                      onButtonChange(btn.id, !pressed);
                    }}
                  >
                    {pressed ? "Release" : "Latch"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {pots.length > 0 && (
        <div className="panel-card">
          <div className="panel-title">Potentiometers</div>
          {pots.map((pot) => {
            const pos = sim?.potPositions[pot.id] ?? Number(pot.params.position ?? 0.5);
            return (
              <div key={pot.id} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div className="row-between" style={{ fontSize: 12 }}>
                  <span>{pot.label}</span>
                  <span className="mono">{Math.round(pos * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={pos}
                  onChange={(e) => onPotChange(pot.id, Number(e.target.value))}
                />
              </div>
            );
          })}
        </div>
      )}

      {ultrasonics.length > 0 && (
        <div className="panel-card">
          <div className="panel-title">HC-SR04 Ultrasonic Distance</div>
          {ultrasonics.map((us) => {
            const dist = Number(us.params.distanceCm ?? 35);
            return (
              <div key={us.id} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <div className="row-between" style={{ fontSize: 12 }}>
                  <span>{us.label}</span>
                  <span className="mono">{dist} cm</span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={400}
                  step={1}
                  value={dist}
                  onChange={(e) => onSensorChange(us.id, "distanceCm", Number(e.target.value))}
                />
              </div>
            );
          })}
        </div>
      )}

      {dhts.length > 0 && (
        <div className="panel-card">
          <div className="panel-title">DHT22 Environment</div>
          {dhts.map((d) => {
            const temp = Number(d.params.tempC ?? 24);
            const hum = Number(d.params.humidity ?? 52);
            return (
              <div key={d.id} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <div className="row-between" style={{ fontSize: 12 }}>
                  <span>{d.label} Temp</span>
                  <span className="mono">{temp.toFixed(1)} °C</span>
                </div>
                <input
                  type="range"
                  min={-40}
                  max={80}
                  step={0.5}
                  value={temp}
                  onChange={(e) => onSensorChange(d.id, "tempC", Number(e.target.value))}
                />
                <div className="row-between" style={{ fontSize: 12 }}>
                  <span>{d.label} Humidity</span>
                  <span className="mono">{hum.toFixed(0)} %</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={hum}
                  onChange={(e) => onSensorChange(d.id, "humidity", Number(e.target.value))}
                />
              </div>
            );
          })}
        </div>
      )}
    </>
  );
};
