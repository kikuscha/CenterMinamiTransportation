import React, { useMemo, useState } from 'react';
import {
  Play,
  Pause,
  ChevronDown,
  ChevronUp,
  Database,
  CheckCircle2,
  Compass,
} from 'lucide-react';
import type {
  FilterState,
  ServiceDay,
  TransitCategory,
  TransitNetwork,
  ViewMode,
} from '../types/transit';
import { CATEGORY_META, SPEED_OPTIONS, VIEW_THEMES } from '../themes/viewThemes';
import { formatTimeHHMMSS } from '../engine/scheduleEngine';
import { TimelineSparkline } from './TimelineSparkline';

interface TransitHudProps {
  network: TransitNetwork;
  viewMode: ViewMode;
  serviceDay: ServiceDay;
  onChangeServiceDay: (day: ServiceDay) => void;
  timeSec: number;
  onScrubTime: (sec: number) => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
  speed: number;
  onChangeSpeed: (speed: number) => void;
  filters: FilterState;
  onToggleFilter: (cat: TransitCategory) => void;
  hiddenRouteIds: Set<string>;
  onToggleRoute: (routeId: string) => void;
  onResetRoutes: () => void;
  countsByCategory: Record<TransitCategory, number>;
  countsByRoute: Record<string, number>;
  densityCurve: number[];
}

const SERVICE_DAYS: { id: ServiceDay; labelEn: string; labelJa: string }[] = [
  { id: 'weekday', labelEn: 'Weekday', labelJa: '平日' },
  { id: 'saturday', labelEn: 'Saturday', labelJa: '土曜' },
  { id: 'holiday', labelEn: 'Sun / Hol', labelJa: '休日' },
];

const CATEGORIES: TransitCategory[] = [
  'subway-blue',
  'subway-green',
  'bus-yokohama',
  'bus-tokyu',
];

export const TransitHud: React.FC<TransitHudProps> = ({
  network,
  viewMode,
  serviceDay,
  onChangeServiceDay,
  timeSec,
  onScrubTime,
  isPlaying,
  onTogglePlay,
  speed,
  onChangeSpeed,
  filters,
  onToggleFilter,
  hiddenRouteIds,
  onToggleRoute,
  onResetRoutes,
  countsByCategory,
  countsByRoute,
  densityCurve,
}) => {
  const [busDrawerOpen, setBusDrawerOpen] = useState(false);
  const theme = VIEW_THEMES[viewMode];
  const totalActive = Object.values(countsByCategory).reduce((a, b) => a + b, 0);
  const isOfficialGtfs = network.meta.source === 'odpt-gtfs';

  const busRoutes = useMemo(() => {
    return Object.values(network.routes)
      .filter((r) => r.category === 'bus-yokohama' || r.category === 'bus-tokyu')
      .sort((a, b) => {
        if (a.category !== b.category) {
          return a.category === 'bus-yokohama' ? -1 : 1;
        }
        return a.code.localeCompare(b.code, 'ja', { numeric: true });
      });
  }, [network.routes]);

  return (
    <div className={`hud-layer hud-mode--${viewMode}`}>
      {/* Top-Left Station & Filter Card */}
      <aside className={`station-card station-card--${viewMode}`}>
        <div className="station-stripe" aria-hidden="true">
          <span style={{ background: '#0072BC' }} />
          <span style={{ background: '#00AC9A' }} />
        </div>

        <div className="station-card-body">
          <div className="station-codes-row">
            <span className="st-code st-code--blue">B29</span>
            <span className="st-code st-code--green">G04</span>
            {viewMode === 'topo3d' && (
              <span className="st-topo-tag">
                <Compass size={10} /> 3D
              </span>
            )}
            <span className="st-active-pill">{totalActive} active</span>
          </div>

          <h1 className="station-title">センター南駅</h1>
          <div className="station-subtitle">
            Center Minami Transit · Blue Line to Shin-Yokohama
          </div>

          <div
            className={`data-source-pill ${isOfficialGtfs ? 'is-official' : 'is-interim'}`}
            title={network.meta.sourceLabel}
          >
            {isOfficialGtfs ? <CheckCircle2 size={11} /> : <Database size={11} />}
            <span>
              {isOfficialGtfs
                ? 'ODPT Official Live Timetable'
                : 'OSM Roads · Interim Schedule'}
            </span>
          </div>

          <div className="station-divider" />

          {/* Transit Category Toggles */}
          <div className="cat-list">
            {CATEGORIES.map((cat) => {
              const active = filters[cat];
              const color = theme.colors[cat].stroke;
              return (
                <button
                  key={cat}
                  className={`cat-chip ${active ? 'is-on' : 'is-off'}`}
                  onClick={() => onToggleFilter(cat)}
                >
                  <span
                    className="cat-swatch"
                    style={{ background: active ? color : '#CBD5E1' }}
                  />
                  <span className="cat-label">{CATEGORY_META[cat].short}</span>
                  <span className="cat-count">{countsByCategory[cat]}</span>
                </button>
              );
            })}
          </div>

          {/* Expandable Per-Route Bus Filter */}
          <div className="bus-drawer-wrap">
            <button
              className="bus-drawer-toggle"
              onClick={() => setBusDrawerOpen((o) => !o)}
              aria-expanded={busDrawerOpen}
            >
              <span>
                Filter Bus Routes ({busRoutes.length - hiddenRouteIds.size}/{busRoutes.length})
              </span>
              {busDrawerOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>

            {busDrawerOpen && (
              <div className="bus-route-grid-wrap">
                {hiddenRouteIds.size > 0 && (
                  <button className="bus-reset-btn" onClick={onResetRoutes}>
                    Show all routes
                  </button>
                )}
                <div className="bus-route-grid">
                  {busRoutes.map((route) => {
                    const catEnabled = filters[route.category];
                    const routeOn = catEnabled && !hiddenRouteIds.has(route.id);
                    const color = theme.colors[route.category].stroke;
                    const activeCount = countsByRoute[route.id] ?? 0;
                    return (
                      <button
                        key={route.id}
                        className={`bus-pill-btn ${routeOn ? 'is-on' : 'is-off'}`}
                        onClick={() => onToggleRoute(route.id)}
                        title={`${route.nameJa} (${route.operatorJa})`}
                        style={
                          routeOn
                            ? { borderColor: color, color }
                            : undefined
                        }
                      >
                        <span className="bus-pill-code">{route.code}</span>
                        <span className="bus-pill-cnt">{activeCount}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Bottom Floating Timeline Deck */}
      <section className={`timeline-deck timeline-deck--${viewMode}`}>
        <div className="deck-top">
          <div className="day-seg" role="group" aria-label="Service Calendar">
            {SERVICE_DAYS.map((d) => (
              <button
                key={d.id}
                className={`day-btn ${serviceDay === d.id ? 'is-active' : ''}`}
                onClick={() => onChangeServiceDay(d.id)}
              >
                {d.labelEn} <span className="day-ja">{d.labelJa}</span>
              </button>
            ))}
          </div>

          <div className="clock-readout">{formatTimeHHMMSS(timeSec)}</div>

          <div className="speed-group" role="group" aria-label="Playback speed">
            {SPEED_OPTIONS.map((sp) => (
              <button
                key={sp}
                className={`speed-btn ${speed === sp ? 'is-active' : ''}`}
                onClick={() => onChangeSpeed(sp)}
              >
                {sp}×
              </button>
            ))}
          </div>
        </div>

        <div className="deck-bottom">
          <button
            className="play-btn"
            onClick={onTogglePlay}
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            {isPlaying ? <Pause size={15} /> : <Play size={15} />}
          </button>

          <div className="scrubber-wrap">
            <TimelineSparkline
              density={densityCurve}
              timeSec={timeSec}
              viewMode={viewMode}
              height={18}
            />
            <input
              type="range"
              min={0}
              max={86400}
              step={15}
              value={Math.round(timeSec)}
              onChange={(e) => onScrubTime(Number(e.target.value))}
              className={`hud-slider hud-slider--${viewMode}`}
              aria-label="Simulation time"
            />
            <div className="timeline-ticks">
              <span>00:00</span>
              <span>04:00</span>
              <span>08:00</span>
              <span>12:00</span>
              <span>16:00</span>
              <span>20:00</span>
              <span>24:00</span>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
