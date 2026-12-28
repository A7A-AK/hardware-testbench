import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getPartDef, isBoardType, WIRE_COLORS } from "../catalog/parts";
import { parseProject, serializeProject } from "../catalog/serialize";
import { evaluateCircuit } from "../electrical/erc";
import { createEmptyProject, getPresetById } from "../examples/presets";
import { SimulationRunner } from "../runtime/board-runtime";
import type {
  CircuitProject,
  ElectricalDiagnostic,
  PartInstance,
  PartType,
  SimulationSnapshot,
} from "../types/circuit";
import { snapToGrid } from "../viewport/meshes";
import {
  isValidPinEndpoint,
  WorkbenchViewport,
  type HoverPinInfo,
  type InteractionMode,
  type PerformanceStats,
  type WireStartInfo,
} from "../viewport/workbench-viewport";
import type { WirelessHubSnapshot } from "../wireless/hub";
import { CatalogRail } from "./CatalogRail";
import { CodeTab } from "./CodeTab";
import { ElectricalTab } from "./ElectricalTab";
import { MonitorTab } from "./MonitorTab";
import { SelectionBar } from "./SelectionBar";
import { TopBar } from "./TopBar";
import { WirelessTab } from "./WirelessTab";

type InspectorTab = "code" | "electrical" | "monitor" | "wireless";

function findOpenBenchSlot(parts: PartInstance[]): { x: number; z: number } {
  for (let ring = 0; ring < 10; ring++) {
    for (let dx = -ring; dx <= ring; dx++) {
      for (let dz = -ring; dz <= ring; dz++) {
        const cx = snapToGrid(dx * 3.556);
        const cz = snapToGrid(dz * 3.556);
        const overlaps = parts.some((p) => Math.hypot(p.x - cx, p.z - cz) < 2.8);
        if (!overlaps) return { x: cx, z: cz };
      }
    }
  }
  return { x: 0, z: snapToGrid(parts.length * 1.5) };
}

export const App: React.FC = () => {
  const [presetId, setPresetId] = useState("uno-servo-led");
  const [project, setProject] = useState<CircuitProject>(() => getPresetById("uno-servo-led"));
  const [mode, setMode] = useState<InteractionMode>("select");
  const [wireColor, setWireColor] = useState("#3b82f6");
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [selectedWireId, setSelectedWireId] = useState<string | null>(null);
  const [activeBoardId, setActiveBoardId] = useState<string | null>("uno1");
  const [activeTab, setActiveTab] = useState<InspectorTab>("code");
  const [drawerCollapsed, setDrawerCollapsed] = useState(false);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 900px)").matches
      : false
  );
  const [mobileSheet, setMobileSheet] = useState<null | "parts" | "inspector">(null);
  const [mobileSheetExpanded, setMobileSheetExpanded] = useState(false);
  const [wireStartInfo, setWireStartInfo] = useState<WireStartInfo | null>(null);
  const [focusedDiagId, setFocusedDiagId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; isError?: boolean } | null>(null);
  const [buzzerMuted, setBuzzerMuted] = useState(true);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 900px)");
    const onChange = (e: MediaQueryListEvent) => {
      setIsMobile(e.matches);
      if (!e.matches) setMobileSheet(null);
    };
    setIsMobile(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // Imperative DOM refs for high-frequency hover tooltip & FPS badge (zero React re-renders!)
  const tooltipRef = useRef<HTMLDivElement>(null);
  const fpsBadgeRef = useRef<HTMLDivElement>(null);

  const runnerRef = useRef<SimulationRunner | null>(null);
  if (!runnerRef.current) {
    runnerRef.current = new SimulationRunner();
  }
  const runner = runnerRef.current;

  const [sim, setSim] = useState<SimulationSnapshot | null>(null);
  const [wirelessSnap, setWirelessSnap] = useState<WirelessHubSnapshot>(() =>
    runner.getWirelessHub().getSnapshot()
  );

  const running = Boolean(sim?.running);

  // Static electrical report when stopped; live report when running
  const staticElectrical = useMemo(() => evaluateCircuit(project), [project]);
  const electrical = running && sim ? sim.electrical : staticElectrical;

  const showToast = useCallback((text: string, isError = false) => {
    setToast({ text, isError });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  // Subscribe to SimulationRunner and VirtualWirelessHub updates:
  // Push straight to Three.js at 60 fps while throttling React UI reconciliation to ~15 Hz
  useEffect(() => {
    let lastReactSyncMs = 0;
    let pendingTimer: ReturnType<typeof setTimeout> | null = null;
    let latestSnap: SimulationSnapshot | null = null;

    const flushReact = () => {
      pendingTimer = null;
      if (!latestSnap) return;
      lastReactSyncMs = performance.now();
      setSim(latestSnap);
      setWirelessSnap(runner.getWirelessHub().getSnapshot());
    };

    const unsubSim = runner.onUpdate((nextSnap) => {
      latestSnap = nextSnap;
      // Zero-latency imperative push to WebGL viewport
      viewportRef.current?.updateVisuals(nextSnap, nextSnap.electrical);
      const now = performance.now();
      if (!nextSnap.running || now - lastReactSyncMs >= 66) {
        if (pendingTimer) {
          clearTimeout(pendingTimer);
          pendingTimer = null;
        }
        flushReact();
      } else if (!pendingTimer) {
        pendingTimer = setTimeout(flushReact, 66 - (now - lastReactSyncMs));
      }
    });

    const unsubHub = runner.getWirelessHub().onChange(() => {
      setWirelessSnap(runner.getWirelessHub().getSnapshot());
    });

    return () => {
      if (pendingTimer) clearTimeout(pendingTimer);
      unsubSim();
      unsubHub();
      runner.dispose();
    };
  }, [runner]);

  // Web Audio buzzer oscillator synchronized with active buzzer frequency
  const audioRef = useRef<{ ctx: AudioContext; osc: OscillatorNode; gain: GainNode } | null>(null);
  useEffect(() => {
    const activeFreq =
      running && !buzzerMuted
        ? Object.values(sim?.buzzerFreqHz ?? {}).find((f) => f > 0) ?? 0
        : 0;

    if (activeFreq > 0) {
      if (!audioRef.current && typeof AudioContext !== "undefined") {
        const ctx = new AudioContext();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "square";
        gain.gain.value = 0.04;
        osc.connect(gain).connect(ctx.destination);
        osc.start();
        audioRef.current = { ctx, osc, gain };
      }
      if (audioRef.current) {
        audioRef.current.osc.frequency.setValueAtTime(activeFreq, audioRef.current.ctx.currentTime);
        audioRef.current.gain.gain.setValueAtTime(0.04, audioRef.current.ctx.currentTime);
      }
    } else if (audioRef.current) {
      audioRef.current.gain.gain.setValueAtTime(0, audioRef.current.ctx.currentTime);
    }
  }, [running, buzzerMuted, sim]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        void audioRef.current.ctx.close();
        audioRef.current = null;
      }
    };
  }, []);

  // Three.js viewport lifecycle
  const viewportHostRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<WorkbenchViewport | null>(null);

  const handleMovePart = useCallback((partId: string, x: number, z: number) => {
    setProject((prev) => ({
      ...prev,
      parts: prev.parts.map((p) => (p.id === partId ? { ...p, x, z } : p)),
    }));
  }, []);

  const handleCreateWire = useCallback((from: string, to: string, color: string) => {
    setProject((prev) => {
      if (from === to || !isValidPinEndpoint(prev.parts, from) || !isValidPinEndpoint(prev.parts, to)) {
        return prev;
      }
      const exists = prev.wires.some(
        (w) => (w.from === from && w.to === to) || (w.from === to && w.to === from)
      );
      if (exists) return prev;
      return {
        ...prev,
        wires: [...prev.wires, { id: `w_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, from, to, color }],
      };
    });
  }, []);

  const handleButtonChange = useCallback(
    (partId: string, pressed: boolean) => {
      runner.setButtonPressed(partId, pressed);
    },
    [runner]
  );

  const handlePotChange = useCallback(
    (partId: string, pos: number) => {
      setProject((prev) => ({
        ...prev,
        parts: prev.parts.map((p) =>
          p.id === partId ? { ...p, params: { ...p.params, position: pos } } : p
        ),
      }));
      runner.setPotPosition(partId, pos);
    },
    [runner]
  );

  const handleResetBoard = useCallback(
    (boardId: string) => {
      runner.resetBoard(boardId);
      showToast("Board reset.");
    },
    [runner, showToast]
  );

  const handleToggleSupply = useCallback(
    (partId: string) => {
      setProject((prev) => {
        const target = prev.parts.find((p) => p.id === partId);
        const nextEnabled = target ? target.params.enabled === false : true;
        runner.setSupplyEnabled(partId, nextEnabled);
        return {
          ...prev,
          parts: prev.parts.map((p) =>
            p.id === partId ? { ...p, params: { ...p.params, enabled: nextEnabled } } : p
          ),
        };
      });
    },
    [runner]
  );

  const handleSonarDistanceChange = useCallback(
    (partId: string, distanceCm: number) => {
      setProject((prev) => ({
        ...prev,
        parts: prev.parts.map((p) =>
          p.id === partId ? { ...p, params: { ...p.params, distanceCm } } : p
        ),
      }));
      runner.setSensorValues(partId, { distanceCm });
    },
    [runner]
  );

  const handleHoverPin = useCallback((info: HoverPinInfo | null) => {
    const el = tooltipRef.current;
    if (!el) return;
    if (!info) {
      el.style.display = "none";
      return;
    }
    el.style.display = "flex";
    el.style.transform = `translate3d(${info.screenX + 14}px, ${info.screenY - 12}px, 0)`;
    const nodes: HTMLElement[] = [];
    const strong = document.createElement("strong");
    strong.textContent = info.partLabel;
    nodes.push(strong);

    const pinSpan = document.createElement("span");
    pinSpan.textContent = info.pinLabel;
    nodes.push(pinSpan);

    const roleSpan = document.createElement("span");
    roleSpan.className = "pin-tooltip-muted";
    roleSpan.textContent = info.role;
    nodes.push(roleSpan);

    if (info.maxVoltage !== undefined) {
      const maxSpan = document.createElement("span");
      maxSpan.className = "pin-tooltip-muted";
      maxSpan.textContent = `max ${info.maxVoltage}V`;
      nodes.push(maxSpan);
    }

    const liveSpan = document.createElement("span");
    liveSpan.style.color = "var(--primary-hover)";
    liveSpan.textContent = info.liveVoltage !== null ? `${info.liveVoltage.toFixed(2)}V` : "Float";
    nodes.push(liveSpan);

    el.replaceChildren(...nodes);
  }, []);

  const handlePerfStats = useCallback((stats: PerformanceStats) => {
    const el = fpsBadgeRef.current;
    if (!el) return;
    el.textContent = `${stats.fps} FPS · ${stats.frameMs} ms · ${stats.drawCalls} dc`;
  }, []);

  useEffect(() => {
    const host = viewportHostRef.current;
    if (!host) return;
    const vp = new WorkbenchViewport({
      onSelectPart: (id) => {
        setSelectedPartId(id);
        if (id) {
          setProject((cur) => {
            const p = cur.parts.find((x) => x.id === id);
            if (p && isBoardType(p.type)) setActiveBoardId(p.id);
            return cur;
          });
        }
      },
      onSelectWire: setSelectedWireId,
      onMovePart: handleMovePart,
      onCreateWire: handleCreateWire,
      onWireStartChange: setWireStartInfo,
      onHoverPin: handleHoverPin,
      onButtonChange: handleButtonChange,
      onPotChange: handlePotChange,
      onResetBoard: handleResetBoard,
      onToggleSupply: handleToggleSupply,
      onSonarDistanceChange: handleSonarDistanceChange,
      onPerfStats: handlePerfStats,
    });
    vp.mount(host);
    viewportRef.current = vp;
    return () => {
      vp.dispose();
      viewportRef.current = null;
    };
  }, [
    handleMovePart,
    handleCreateWire,
    handleHoverPin,
    handleButtonChange,
    handlePotChange,
    handleResetBoard,
    handleToggleSupply,
    handleSonarDistanceChange,
    handlePerfStats,
  ]);

  // Sync project, selection, mode, and live visuals to Three.js viewport
  useEffect(() => {
    viewportRef.current?.setProject(project, electrical);
  }, [project]);

  useEffect(() => {
    viewportRef.current?.updateVisuals(sim, electrical);
  }, [sim, electrical]);

  useEffect(() => {
    viewportRef.current?.setMode(mode);
  }, [mode]);

  useEffect(() => {
    viewportRef.current?.setWireColor(wireColor);
  }, [wireColor]);

  useEffect(() => {
    viewportRef.current?.setRunning(running);
  }, [running]);

  useEffect(() => {
    viewportRef.current?.setSelectedPart(selectedPartId);
  }, [selectedPartId]);

  useEffect(() => {
    viewportRef.current?.setSelectedWire(selectedWireId);
  }, [selectedWireId]);

  useEffect(() => {
    const t = setTimeout(() => viewportRef.current?.resize(), 50);
    return () => clearTimeout(t);
  }, [drawerCollapsed, isMobile]);

  // Actions
  const handleSelectPreset = (id: string) => {
    if (running) runner.stop();
    viewportRef.current?.cancelWire();
    setPresetId(id);
    const next = id === "empty" ? createEmptyProject() : getPresetById(id);
    setProject(next);
    setSim(null);
    setSelectedPartId(null);
    setSelectedWireId(null);
    setFocusedDiagId(null);
    viewportRef.current?.focusFault(null);
    const firstBoard = next.parts.find((p) => isBoardType(p.type));
    setActiveBoardId(firstBoard?.id ?? null);
    if (id === "wiring-fault-demo") setActiveTab("electrical");
    else if (id === "esp32-wireless-remote") setActiveTab("wireless");
  };

  const handleAddPart = (type: PartType) => {
    const def = getPartDef(type);
    const slot = findOpenBenchSlot(project.parts);
    const count = project.parts.filter((p) => p.type === type).length + 1;
    const id = `${type.replace(/-/g, "")}_${Date.now().toString(36).slice(-4)}`;
    const newPart: PartInstance = {
      id,
      type,
      label: `${def.shortName} ${count}`,
      x: slot.x,
      z: slot.z,
      rotationY: 0,
      params: { ...def.defaultParams },
      sketch: isBoardType(type)
        ? `void setup() {\n  Serial.begin(115200);\n}\n\nvoid loop() {\n  delay(500);\n}\n`
        : "",
    };
    setProject((prev) => ({ ...prev, parts: [...prev.parts, newPart] }));
    setSelectedPartId(id);
    if (isBoardType(type)) setActiveBoardId(id);
    if (isMobile) setMobileSheet(null);
  };

  const handleRotatePart = useCallback((id: string) => {
    setProject((prev) => ({
      ...prev,
      parts: prev.parts.map((p) =>
        p.id === id ? { ...p, rotationY: (p.rotationY + 90) % 360 } : p
      ),
    }));
  }, []);

  const handleDeletePart = useCallback((id: string) => {
    viewportRef.current?.cancelWire();
    setProject((prev) => ({
      ...prev,
      parts: prev.parts.filter((p) => p.id !== id),
      wires: prev.wires.filter((w) => !w.from.startsWith(`${id}:`) && !w.to.startsWith(`${id}:`)),
    }));
    setSelectedPartId((cur) => (cur === id ? null : cur));
  }, []);

  const handleDeleteWire = useCallback((id: string) => {
    setProject((prev) => ({ ...prev, wires: prev.wires.filter((w) => w.id !== id) }));
    setSelectedWireId((cur) => (cur === id ? null : cur));
  }, []);

  const handleToggleRun = useCallback(() => {
    if (running) {
      runner.stop();
      setSim(runner.getSnapshot());
    } else {
      const res = runner.start(project);
      setSim(runner.getSnapshot());
      if (!res.ok) {
        setActiveTab("code");
        if (isMobile) setMobileSheet("inspector");
        else setDrawerCollapsed(false);
        showToast("Sketch error detected. Check the Code tab.", true);
      }
    }
  }, [running, runner, project, showToast, isMobile]);

  const handleSaveJson = () => {
    const json = serializeProject(project);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "bench3d"}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Saved circuit JSON.");
  };

  const handleLoadJson = (raw: string) => {
    const parsed = parseProject(raw);
    if (!parsed.ok) {
      showToast(parsed.error, true);
      return;
    }
    if (running) runner.stop();
    viewportRef.current?.cancelWire();
    setProject(parsed.project);
    setSim(null);
    setSelectedPartId(null);
    setSelectedWireId(null);
    setFocusedDiagId(null);
    viewportRef.current?.focusFault(null);
    const firstBoard = parsed.project.parts.find((p) => isBoardType(p.type));
    setActiveBoardId(firstBoard?.id ?? null);
    showToast(`Loaded "${parsed.project.name}".`);
  };

  const handleFocusDiagnostic = (diag: ElectricalDiagnostic | null) => {
    setFocusedDiagId(diag?.id ?? null);
    viewportRef.current?.focusFault(diag);
    if (diag && isMobile) setMobileSheet(null);
  };

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (e.key === "Escape") {
        viewportRef.current?.cancelWire();
        setSelectedPartId(null);
        setSelectedWireId(null);
        handleFocusDiagnostic(null);
      } else if ((e.key === "r" || e.key === "R") && selectedPartId && !running) {
        handleRotatePart(selectedPartId);
      } else if ((e.key === "Delete" || e.key === "Backspace") && !running) {
        if (selectedPartId) handleDeletePart(selectedPartId);
        else if (selectedWireId) handleDeleteWire(selectedWireId);
      } else if ((e.key === "w" || e.key === "W") && !running) {
        setMode((m) => (m === "wire" ? "select" : "wire"));
      } else if (e.code === "Space") {
        e.preventDefault();
        handleToggleRun();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedPartId, selectedWireId, running, handleRotatePart, handleDeletePart, handleDeleteWire, handleToggleRun]);

  const selectedPart = project.parts.find((p) => p.id === selectedPartId) ?? null;
  const selectedWire = project.wires.find((w) => w.id === selectedWireId) ?? null;
  const errorCount = electrical.diagnostics.filter((d) => d.severity === "error").length;
  const warnCount = electrical.diagnostics.filter((d) => d.severity === "warning").length;

  const openInspectorTab = (tab: InspectorTab) => {
    setActiveTab(tab);
    if (isMobile) {
      setMobileSheet((cur) => (cur === "inspector" && activeTab === tab ? null : "inspector"));
    } else {
      setDrawerCollapsed(false);
    }
  };

  const renderInspectorTabsHeader = (showDesktopCollapse: boolean) => (
    <div className="inspector-tabs">
      {(["code", "electrical", "monitor", "wireless"] as InspectorTab[]).map((tab) => (
        <button
          key={tab}
          type="button"
          className={`tab-btn ${activeTab === tab ? "active" : ""}`}
          onClick={() => setActiveTab(tab)}
        >
          {tab === "code"
            ? "Code"
            : tab === "electrical"
            ? "Electrical"
            : tab === "monitor"
            ? "Monitor"
            : "Wireless"}
        </button>
      ))}
      {showDesktopCollapse && (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          style={{ width: 24, padding: 0 }}
          title="Collapse inspector"
          onClick={() => setDrawerCollapsed(true)}
        >
          ›
        </button>
      )}
    </div>
  );

  const renderInspectorBody = () => (
    <div className="inspector-body">
      {activeTab === "code" && (
        <CodeTab
          parts={project.parts}
          activeBoardId={activeBoardId}
          onSelectBoard={setActiveBoardId}
          onUpdateSketch={(boardId, sketch) => {
            setProject((prev) => ({
              ...prev,
              parts: prev.parts.map((p) => (p.id === boardId ? { ...p, sketch } : p)),
            }));
          }}
          boardStatus={sim?.boardStatus ?? {}}
          running={running}
        />
      )}

      {activeTab === "electrical" && (
        <ElectricalTab
          electrical={electrical}
          focusedDiagId={focusedDiagId}
          onFocusDiagnostic={handleFocusDiagnostic}
        />
      )}

      {activeTab === "monitor" && (
        <MonitorTab
          parts={project.parts}
          sim={sim}
          running={running}
          buzzerMuted={buzzerMuted}
          onToggleBuzzerMute={() => setBuzzerMuted((m) => !m)}
          onClearSerial={() => runner.clearSerial()}
          onButtonChange={handleButtonChange}
          onPotChange={handlePotChange}
          onResetBoard={handleResetBoard}
          onToggleSupply={handleToggleSupply}
          onSensorChange={(partId, key, val) => {
            setProject((prev) => ({
              ...prev,
              parts: prev.parts.map((p) =>
                p.id === partId ? { ...p, params: { ...p.params, [key]: val } } : p
              ),
            }));
            runner.setSensorValues(partId, { [key]: val });
          }}
        />
      )}

      {activeTab === "wireless" && (
        <WirelessTab
          parts={project.parts}
          hub={runner.getWirelessHub()}
          snapshot={wirelessSnap}
          running={running}
        />
      )}
    </div>
  );

  return (
    <div className="workbench-shell">
      <TopBar
        presetId={presetId}
        onSelectPreset={handleSelectPreset}
        mode={mode}
        onChangeMode={setMode}
        wireColor={wireColor}
        onChangeWireColor={setWireColor}
        electrical={electrical}
        onOpenElectrical={() => openInspectorTab("electrical")}
        running={running}
        onToggleRun={handleToggleRun}
        onFitView={() => viewportRef.current?.fitCircuit()}
        onSaveJson={handleSaveJson}
        onLoadJson={handleLoadJson}
      />

      <div className="workbench-body">
        {!isMobile && <CatalogRail disabled={running} onAddPart={handleAddPart} />}

        <main className="viewport-stage">
          <div ref={viewportHostRef} className="viewport-canvas-host" />

          {running && (
            <div className="sim-lock-banner">
              <span className="status-dot ok" />
              <span>
                {isMobile
                  ? "Running · Tap buttons, PSU, or drag pots"
                  : "Simulation running · Click buttons, reset, PSU switch, or drag pots & sonar targets in 3D"}
              </span>
            </div>
          )}

          {!running && mode === "wire" && (
            <div className="wire-banner">
              <span>
                {wireStartInfo
                  ? `From ${wireStartInfo.label} · Tap target pin`
                  : "Wire mode · Tap a pin to start"}
              </span>
              {isMobile && (
                <div className="swatch-row" style={{ padding: 0 }}>
                  {WIRE_COLORS.slice(0, 5).map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      className={`swatch ${wireColor === c.hex ? "active" : ""}`}
                      style={{ background: c.hex }}
                      aria-label={`Wire color ${c.name}`}
                      onClick={() => setWireColor(c.hex)}
                    />
                  ))}
                </div>
              )}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  if (wireStartInfo) viewportRef.current?.cancelWire();
                  else setMode("select");
                }}
              >
                {wireStartInfo ? "Cancel" : "Done"}
              </button>
            </div>
          )}

          <div ref={fpsBadgeRef} className="fps-badge" title="Live WebGL frame rate, CPU frame time, and draw calls">
            60 FPS
          </div>

          <div ref={tooltipRef} className="pin-tooltip" style={{ display: "none", left: 0, top: 0 }} />

          {(!isMobile || mobileSheet === null) && (
            <SelectionBar
              running={running}
              selectedPart={selectedPart}
              selectedWire={selectedWire}
              electrical={electrical}
              onRotatePart={handleRotatePart}
              onDeletePart={handleDeletePart}
              onUpdatePartParam={(id, key, value) => {
                setProject((prev) => ({
                  ...prev,
                  parts: prev.parts.map((p) =>
                    p.id === id ? { ...p, params: { ...p.params, [key]: value } } : p
                  ),
                }));
              }}
              onUpdateWireColor={(id, color) => {
                setProject((prev) => ({
                  ...prev,
                  wires: prev.wires.map((w) => (w.id === id ? { ...w, color } : w)),
                }));
              }}
              onDeleteWire={handleDeleteWire}
            />
          )}
        </main>

        {!isMobile && (
          <aside className={`inspector-drawer ${drawerCollapsed ? "collapsed" : ""}`}>
            {drawerCollapsed ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ margin: 6, padding: 0, width: 26 }}
                title="Expand inspector"
                onClick={() => setDrawerCollapsed(false)}
              >
                ‹
              </button>
            ) : (
              <>
                {renderInspectorTabsHeader(true)}
                {renderInspectorBody()}
              </>
            )}
          </aside>
        )}

        {isMobile && mobileSheet !== null && (
          <>
            <div className="mobile-sheet-backdrop" onClick={() => setMobileSheet(null)} />
            <section className={`mobile-sheet ${mobileSheetExpanded ? "expanded" : ""}`}>
              <div className="mobile-sheet-header">
                <span className="panel-title">
                  {mobileSheet === "parts" ? "Component Catalog" : "Inspector"}
                </span>
                <div className="row">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    title={mobileSheetExpanded ? "Shrink sheet" : "Expand sheet"}
                    onClick={() => setMobileSheetExpanded((e) => !e)}
                  >
                    {mobileSheetExpanded ? "▾" : "▴"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    aria-label="Close panel"
                    onClick={() => setMobileSheet(null)}
                  >
                    ✕
                  </button>
                </div>
              </div>

              {mobileSheet === "parts" ? (
                <CatalogRail disabled={running} onAddPart={handleAddPart} />
              ) : (
                <>
                  {renderInspectorTabsHeader(false)}
                  {renderInspectorBody()}
                </>
              )}
            </section>
          </>
        )}
      </div>

      {isMobile && (
        <nav className="mobile-dock" aria-label="Mobile workspace tools">
          <button
            type="button"
            className={`dock-btn ${mobileSheet === "parts" ? "active" : ""}`}
            onClick={() => setMobileSheet((cur) => (cur === "parts" ? null : "parts"))}
          >
            Parts
          </button>
          <button
            type="button"
            className={`dock-btn ${mode === "wire" && !running ? "active" : ""}`}
            disabled={running}
            onClick={() => {
              setMobileSheet(null);
              setMode((m) => (m === "wire" ? "select" : "wire"));
            }}
          >
            Wire
          </button>
          <button
            type="button"
            className={`dock-btn ${mobileSheet === "inspector" && activeTab === "code" ? "active" : ""}`}
            onClick={() => openInspectorTab("code")}
          >
            Code
          </button>
          <button
            type="button"
            className={`dock-btn ${mobileSheet === "inspector" && activeTab === "electrical" ? "active" : ""}`}
            onClick={() => openInspectorTab("electrical")}
          >
            <span className={`status-dot ${errorCount > 0 ? "err" : warnCount > 0 ? "warn" : "ok"}`} />
            <span>Check</span>
          </button>
          <button
            type="button"
            className={`dock-btn ${
              mobileSheet === "inspector" && (activeTab === "monitor" || activeTab === "wireless") ? "active" : ""
            }`}
            onClick={() => openInspectorTab("monitor")}
          >
            Monitor
          </button>
        </nav>
      )}

      {toast && (
        <div className={`toast-banner ${toast.isError ? "error" : ""}`}>{toast.text}</div>
      )}
    </div>
  );
};
