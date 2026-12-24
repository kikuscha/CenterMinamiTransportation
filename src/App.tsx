import React, { useCallback, useEffect, useRef, useState } from 'react';
import { loadTransitNetwork, loadTripsForDay } from './data/dataLoader';
import { ScheduleEngine } from './engine/scheduleEngine';
import type {
  ActiveVehicle,
  CompactTrip,
  FilterState,
  SelectedEntity,
  ServiceDay,
  StopPulse,
  TransitCategory,
  TransitNetwork,
  ViewMode,
} from './types/transit';
import { TransitMapCanvas } from './components/TransitMapCanvas';
import { ViewModeBar } from './components/ViewModeBar';
import { TransitHud } from './components/TransitHud';
import { VehicleTooltip } from './components/VehicleTooltip';

function readInitialViewMode(): ViewMode {
  const param = new URLSearchParams(window.location.search)
    .get('view')
    ?.toLowerCase();
  if (param === '3d' || param === 'topo3d') return 'topo3d';
  return 'daylight';
}

export const App: React.FC = () => {
  const [network, setNetwork] = useState<TransitNetwork | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const engineRef = useRef<ScheduleEngine | null>(null);

  const [viewMode, setViewMode] = useState<ViewMode>(readInitialViewMode);
  const [serviceDay, setServiceDay] = useState<ServiceDay>('weekday');
  const [dayTrips, setDayTrips] = useState<CompactTrip[]>([]);
  const [densityCurve, setDensityCurve] = useState<number[]>([]);

  const [isPlaying, setIsPlaying] = useState(true);
  const [speed, setSpeed] = useState<number>(30);
  const [filters, setFilters] = useState<FilterState>({
    'subway-blue': true,
    'subway-green': true,
    'bus-yokohama': true,
    'bus-tokyu': true,
  });
  const [hiddenRouteIds, setHiddenRouteIds] = useState<Set<string>>(
    () => new Set()
  );
  const [selectedEntity, setSelectedEntity] = useState<SelectedEntity>(null);
  const [cameraCommand, setCameraCommand] = useState<{
    type: 'fit' | 'hub' | 'orbit';
    seq: number;
  } | null>(null);

  // Start at 09:30:00 when Subway Blue/Green, Municipal Bus, and Tokyu Bus are all active
  const timeRef = useRef<number>(9 * 3600 + 30 * 60);
  const [displayTimeSec, setDisplayTimeSec] = useState<number>(timeRef.current);

  const vehiclesRef = useRef<ActiveVehicle[]>([]);
  const stopPulsesRef = useRef<Map<string, StopPulse>>(new Map());
  const [countsByCategory, setCountsByCategory] = useState<
    Record<TransitCategory, number>
  >({
    'subway-blue': 0,
    'subway-green': 0,
    'bus-yokohama': 0,
    'bus-tokyu': 0,
  });
  const [countsByRoute, setCountsByRoute] = useState<Record<string, number>>({});
  const [inspectVehiclesSnapshot, setInspectVehiclesSnapshot] = useState<
    ActiveVehicle[]
  >([]);

  const isPlayingRef = useRef(isPlaying);
  const speedRef = useRef(speed);
  const serviceDayRef = useRef(serviceDay);
  const filtersRef = useRef(filters);
  const hiddenRoutesRef = useRef(hiddenRouteIds);
  const selectedRef = useRef(selectedEntity);

  isPlayingRef.current = isPlaying;
  speedRef.current = speed;
  serviceDayRef.current = serviceDay;
  filtersRef.current = filters;
  hiddenRoutesRef.current = hiddenRouteIds;
  selectedRef.current = selectedEntity;

  // 1. Load static network JSON once
  useEffect(() => {
    let cancelled = false;
    loadTransitNetwork()
      .then((net) => {
        if (cancelled) return;
        engineRef.current = new ScheduleEngine(net);
        setNetwork(net);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 2. Load trips JSON on demand for the selected service day
  useEffect(() => {
    if (!network || !engineRef.current) return;
    let cancelled = false;
    loadTripsForDay(serviceDay)
      .then((payload) => {
        if (cancelled || !engineRef.current) return;
        engineRef.current.setTripsForDay(serviceDay, payload.trips);
        setDayTrips(payload.trips);
        setDensityCurve(engineRef.current.getDensityCurve(serviceDay));
        const res = engineRef.current.evaluate(
          serviceDay,
          timeRef.current,
          filtersRef.current,
          hiddenRoutesRef.current
        );
        vehiclesRef.current = res.vehicles;
        stopPulsesRef.current = res.stopPulses;
        setCountsByCategory(res.countsByCategory);
        setCountsByRoute(res.countsByRoute);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [network, serviceDay]);

  const handleChangeViewMode = useCallback((next: ViewMode) => {
    setViewMode(next);
    const url = new URL(window.location.href);
    if (next === 'topo3d') {
      url.searchParams.set('view', '3d');
    } else {
      url.searchParams.delete('view');
    }
    window.history.replaceState({}, '', url.toString());
  }, []);

  const handleToggleFilter = useCallback((cat: TransitCategory) => {
    setFilters((prev) => ({ ...prev, [cat]: !prev[cat] }));
  }, []);

  const handleToggleRoute = useCallback((routeId: string) => {
    setHiddenRouteIds((prev) => {
      const next = new Set(prev);
      if (next.has(routeId)) next.delete(routeId);
      else next.add(routeId);
      return next;
    });
  }, []);

  const handleResetRoutes = useCallback(() => {
    setHiddenRouteIds(new Set());
  }, []);

  const handleScrubTime = useCallback((sec: number) => {
    timeRef.current = sec;
    setDisplayTimeSec(sec);
    const engine = engineRef.current;
    if (!engine) return;
    const res = engine.evaluate(
      serviceDayRef.current,
      sec,
      filtersRef.current,
      hiddenRoutesRef.current
    );
    vehiclesRef.current = res.vehicles;
    stopPulsesRef.current = res.stopPulses;
    setCountsByCategory(res.countsByCategory);
    setCountsByRoute(res.countsByRoute);
    if (selectedRef.current) {
      setInspectVehiclesSnapshot(res.vehicles);
    }
  }, []);

  // Re-evaluate immediately when filters or hidden routes change while paused
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const res = engine.evaluate(
      serviceDay,
      timeRef.current,
      filters,
      hiddenRouteIds
    );
    vehiclesRef.current = res.vehicles;
    stopPulsesRef.current = res.stopPulses;
    setCountsByCategory(res.countsByCategory);
    setCountsByRoute(res.countsByRoute);
    if (selectedEntity) {
      setInspectVehiclesSnapshot(res.vehicles);
    }
  }, [serviceDay, filters, hiddenRouteIds, selectedEntity]);

  // 60fps simulation loop
  useEffect(() => {
    if (!network) return;
    let rafId = 0;
    let lastFrameMs = performance.now();
    let lastUiSyncMs = 0;

    const tick = (nowMs: number) => {
      const dtSec = Math.min(0.1, (nowMs - lastFrameMs) / 1000);
      lastFrameMs = nowMs;

      if (isPlayingRef.current) {
        timeRef.current = (timeRef.current + dtSec * speedRef.current) % 86400;
      }

      const engine = engineRef.current;
      if (engine) {
        const res = engine.evaluate(
          serviceDayRef.current,
          timeRef.current,
          filtersRef.current,
          hiddenRoutesRef.current
        );
        vehiclesRef.current = res.vehicles;
        stopPulsesRef.current = res.stopPulses;

        if (nowMs - lastUiSyncMs >= 85) {
          lastUiSyncMs = nowMs;
          setDisplayTimeSec(timeRef.current);
          setCountsByCategory(res.countsByCategory);
          setCountsByRoute(res.countsByRoute);
          if (selectedRef.current) {
            setInspectVehiclesSnapshot(res.vehicles);
          }
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [network]);

  // Keyboard shortcuts: Space = Play/Pause, T = Toggle 2D/3D Tilt, Esc = Close inspector
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      if (e.code === 'Space') {
        e.preventDefault();
        setIsPlaying((p) => !p);
      } else if (e.key === 't' || e.key === 'T') {
        setViewMode((prev) => {
          const next = prev === 'daylight' ? 'topo3d' : 'daylight';
          const url = new URL(window.location.href);
          if (next === 'topo3d') url.searchParams.set('view', '3d');
          else url.searchParams.delete('view');
          window.history.replaceState({}, '', url.toString());
          return next;
        });
      } else if (e.key === 'Escape') {
        setSelectedEntity(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const issueCamera = useCallback((type: 'fit' | 'hub' | 'orbit') => {
    setCameraCommand((prev) => ({ type, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  if (loadError) {
    return (
      <div className="loading-screen">
        <div className="loading-card">
          <h2>Unable to load transit data</h2>
          <p>{loadError}</p>
          <code>npm run build-interim-data</code>
        </div>
      </div>
    );
  }

  if (!network) {
    return (
      <div className="loading-screen">
        <div className="loading-card">
          <div className="loading-title">センター南駅 · Center Minami Transit</div>
          <p>Loading network geometry &amp; 24-hour timetable…</p>
        </div>
      </div>
    );
  }

  return (
    <div className={`app-shell app-shell--${viewMode}`}>
      <TransitMapCanvas
        network={network}
        viewMode={viewMode}
        filters={filters}
        hiddenRouteIds={hiddenRouteIds}
        vehiclesRef={vehiclesRef}
        stopPulsesRef={stopPulsesRef}
        selectedEntity={selectedEntity}
        onSelectEntity={(ent) => {
          setSelectedEntity(ent);
          setInspectVehiclesSnapshot(vehiclesRef.current);
        }}
        cameraCommand={cameraCommand}
      />

      <ViewModeBar
        viewMode={viewMode}
        onChangeViewMode={handleChangeViewMode}
        onFitExtent={() => issueCamera('fit')}
        onFocusHub={() => issueCamera('hub')}
        onOrbit3D={() => issueCamera('orbit')}
      />

      <TransitHud
        network={network}
        viewMode={viewMode}
        serviceDay={serviceDay}
        onChangeServiceDay={setServiceDay}
        timeSec={displayTimeSec}
        onScrubTime={handleScrubTime}
        isPlaying={isPlaying}
        onTogglePlay={() => setIsPlaying((p) => !p)}
        speed={speed}
        onChangeSpeed={setSpeed}
        filters={filters}
        onToggleFilter={handleToggleFilter}
        hiddenRouteIds={hiddenRouteIds}
        onToggleRoute={handleToggleRoute}
        onResetRoutes={handleResetRoutes}
        countsByCategory={countsByCategory}
        countsByRoute={countsByRoute}
        densityCurve={densityCurve}
      />

      <VehicleTooltip
        viewMode={viewMode}
        selected={selectedEntity}
        vehicles={inspectVehiclesSnapshot}
        network={network}
        dayTrips={dayTrips}
        timeSec={displayTimeSec}
        onClose={() => setSelectedEntity(null)}
      />
    </div>
  );
};

export default App;
