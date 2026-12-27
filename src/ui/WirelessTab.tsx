import React, { useState } from "react";
import type { PartInstance } from "../types/circuit";
import type { VirtualWirelessHub, WirelessHubSnapshot } from "../wireless/hub";

interface WirelessTabProps {
  parts: PartInstance[];
  hub: VirtualWirelessHub;
  snapshot: WirelessHubSnapshot;
  running: boolean;
}

export const WirelessTab: React.FC<WirelessTabProps> = ({ parts, hub, snapshot, running }) => {
  const espBoards = parts.filter((p) => p.type === "esp32-devkit");
  const [selectedBoardId, setSelectedBoardId] = useState<string>(espBoards[0]?.id ?? "");
  const [httpPath, setHttpPath] = useState("/status");
  const [httpMethod, setHttpMethod] = useState("GET");
  const [httpResult, setHttpResult] = useState("");
  const [btInput, setBtInput] = useState("SERVO 135");
  const [bleInputs, setBleInputs] = useState<Record<string, string>>({});
  const [mockUrl, setMockUrl] = useState("http://api.local/sensor");
  const [mockBody, setMockBody] = useState('{"ok":true}');

  const activeBoard = espBoards.find((b) => b.id === selectedBoardId) ?? espBoards[0] ?? null;
  const boardState = activeBoard ? snapshot.boards[activeBoard.id] : undefined;

  const sendHttp = async (pathOverride?: string) => {
    if (!activeBoard) return;
    const targetPath = pathOverride ?? httpPath;
    const res = await hub.dispatchHttpToBoard(activeBoard.id, httpMethod, targetPath);
    setHttpResult(`${res.status} · ${res.body}`);
  };

  return (
    <>
      <div className="panel-card">
        <div className="panel-card-header">
          <span className="panel-title">Virtual Wi-Fi Access Point</span>
          <label className="row" style={{ fontSize: 12 }}>
            <input
              type="checkbox"
              checked={snapshot.ap.online}
              onChange={(e) => hub.setApConfig({ online: e.target.checked })}
            />
            <span>Online</span>
          </label>
        </div>

        <div className="row">
          <input
            className="input mono"
            style={{ flex: 1 }}
            value={snapshot.ap.ssid}
            placeholder="SSID"
            onChange={(e) => hub.setApConfig({ ssid: e.target.value })}
          />
          <input
            className="input mono"
            style={{ flex: 1 }}
            value={snapshot.ap.password}
            placeholder="Password"
            onChange={(e) => hub.setApConfig({ password: e.target.value })}
          />
        </div>

        <label className="row muted" style={{ fontSize: 11.5 }}>
          <input
            type="checkbox"
            checked={snapshot.ap.openMode}
            onChange={(e) => hub.setApConfig({ openMode: e.target.checked })}
          />
          <span>Open test AP (accept any SSID/password)</span>
        </label>
      </div>

      {espBoards.length === 0 ? (
        <div className="panel-card">
          <div className="muted">Add an ESP32 DevKit V1 to test virtual Wi-Fi, HTTP WebServer, Classic Bluetooth, and BLE GATT.</div>
        </div>
      ) : (
        <>
          {espBoards.length > 1 && (
            <select
              className="select"
              value={activeBoard?.id ?? ""}
              onChange={(e) => setSelectedBoardId(e.target.value)}
            >
              {espBoards.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          )}

          {/* Board Wi-Fi & WebServer tester */}
          <div className="panel-card">
            <div className="panel-card-header">
              <span className="panel-title">{activeBoard?.label} Wi-Fi &amp; HTTP</span>
              <span
                className="mono"
                style={{
                  fontSize: 11.5,
                  color: boardState?.wifi.status === "WL_CONNECTED" ? "var(--success)" : "var(--ink-subtle)",
                }}
              >
                {boardState?.wifi.status === "WL_CONNECTED"
                  ? `${boardState.wifi.localIP} (${boardState.wifi.rssi} dBm)`
                  : running
                  ? boardState?.wifi.status ?? "OFF"
                  : "Stopped"}
              </span>
            </div>

            {boardState && boardState.wifi.routes.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {boardState.wifi.routes.map((r) => (
                  <button
                    key={r}
                    type="button"
                    className="btn btn-secondary btn-sm mono"
                    disabled={!running}
                    onClick={() => {
                      const nextPath =
                        r === "/led" ? "/led?state=on" : r === "/servo" ? "/servo?angle=140" : r;
                      setHttpPath(nextPath);
                      void sendHttp(nextPath);
                    }}
                  >
                    {r}
                  </button>
                ))}
              </div>
            )}

            <div className="row">
              <select
                className="select mono"
                style={{ width: 72 }}
                value={httpMethod}
                onChange={(e) => setHttpMethod(e.target.value)}
              >
                <option value="GET">GET</option>
                <option value="POST">POST</option>
              </select>
              <input
                className="input mono"
                style={{ flex: 1 }}
                value={httpPath}
                onChange={(e) => setHttpPath(e.target.value)}
                placeholder="/led?state=on"
              />
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!running}
                onClick={() => void sendHttp()}
              >
                Send
              </button>
            </div>

            {httpResult && (
              <div className="console-box" style={{ maxHeight: 72 }}>
                {httpResult}
              </div>
            )}
          </div>

          {/* Classic Bluetooth Serial */}
          <div className="panel-card">
            <div className="panel-card-header">
              <span className="panel-title">
                Bluetooth Serial{" "}
                {boardState?.btDeviceName ? (
                  <span className="mono muted">({boardState.btDeviceName})</span>
                ) : null}
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={!running || !boardState?.btEnabled}
                onClick={() => activeBoard && hub.btSetPaired(activeBoard.id, !boardState?.btPaired)}
              >
                {boardState?.btPaired ? "Disconnect" : "Pair"}
              </button>
            </div>

            <div className="row">
              <input
                className="input mono"
                style={{ flex: 1 }}
                value={btInput}
                placeholder="LED ON / SERVO 90"
                onChange={(e) => setBtInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && activeBoard && running && btInput.trim()) {
                    hub.btSendToBoard(activeBoard.id, `${btInput.trim()}\n`);
                  }
                }}
              />
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!running || !boardState?.btEnabled}
                onClick={() => {
                  if (activeBoard && btInput.trim()) {
                    hub.btSendToBoard(activeBoard.id, `${btInput.trim()}\n`);
                  }
                }}
              >
                Send
              </button>
            </div>

            <div className="console-box" style={{ maxHeight: 110 }}>
              {!boardState || boardState.btMessages.length === 0 ? (
                <span className="muted">No Bluetooth Serial traffic yet.</span>
              ) : (
                boardState.btMessages.map((m) => (
                  <div key={m.id}>
                    <span className="muted">{m.direction === "rx" ? "HOST → ESP: " : "ESP → HOST: "}</span>
                    <span>{m.text}</span>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* BLE GATT Inspector */}
          <div className="panel-card">
            <div className="panel-card-header">
              <span className="panel-title">
                BLE GATT{" "}
                {boardState?.bleDeviceName ? (
                  <span className="mono muted">({boardState.bleDeviceName})</span>
                ) : null}
              </span>
              <span className="mono muted" style={{ fontSize: 11.5 }}>
                {boardState?.bleAdvertising ? "Advertising" : "Idle"}
              </span>
            </div>

            {!boardState || boardState.bleCharacteristics.length === 0 ? (
              <div className="muted" style={{ fontSize: 12 }}>
                No BLE characteristics registered yet.
              </div>
            ) : (
              boardState.bleCharacteristics.map((ch) => (
                <div key={ch.uuid} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div className="row-between mono" style={{ fontSize: 11.5 }}>
                    <span>
                      {ch.serviceUuid}/{ch.uuid}
                    </span>
                    <span style={{ color: "var(--ink)" }}>{ch.value || "(empty)"}</span>
                  </div>
                  <div className="row">
                    <input
                      className="input mono"
                      style={{ flex: 1 }}
                      placeholder="Write value (e.g. LED ON)"
                      value={bleInputs[ch.uuid] ?? ""}
                      onChange={(e) =>
                        setBleInputs((prev) => ({ ...prev, [ch.uuid]: e.target.value }))
                      }
                    />
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={!running}
                      onClick={() => {
                        if (activeBoard) {
                          hub.bleSetValue(activeBoard.id, ch.uuid, bleInputs[ch.uuid] ?? "", true);
                        }
                      }}
                    >
                      Write
                    </button>
                  </div>
                </div>
              ))
            )}

            {boardState && boardState.bleNotifications.length > 0 && (
              <div className="console-box" style={{ maxHeight: 80 }}>
                {boardState.bleNotifications.slice(-10).map((n) => (
                  <div key={n.id}>
                    <span className="muted">NOTIFY [{n.charUuid}]: </span>
                    <span>{n.value}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}

      {/* Outbound Mock HTTP Endpoints & Log */}
      <div className="panel-card">
        <div className="panel-title">Mock HTTP Endpoints &amp; Traffic Log</div>
        <div className="row">
          <input
            className="input mono"
            style={{ flex: 1 }}
            value={mockUrl}
            onChange={(e) => setMockUrl(e.target.value)}
            placeholder="http://api.local/..."
          />
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => hub.setMockEndpoint(mockUrl, 200, mockBody)}
          >
            Save
          </button>
        </div>
        <input
          className="input mono"
          value={mockBody}
          onChange={(e) => setMockBody(e.target.value)}
          placeholder='{"ok":true}'
        />
        <div className="console-box" style={{ maxHeight: 110 }}>
          {snapshot.httpLogs.length === 0 ? (
            <span className="muted">No HTTP requests logged.</span>
          ) : (
            snapshot.httpLogs.slice(-12).map((log) => (
              <div key={log.id}>
                <span className="muted">[{log.status}] </span>
                <span>
                  {log.method} {log.url}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </>
  );
};
