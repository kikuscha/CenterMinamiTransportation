import React from 'react';
import { X, Navigation, Clock, MapPin } from 'lucide-react';
import type {
  ActiveVehicle,
  CompactTrip,
  SelectedEntity,
  TransitNetwork,
  ViewMode,
} from '../types/transit';
import { VIEW_THEMES } from '../themes/viewThemes';
import { formatTimeHHMM, haversineMeters } from '../engine/scheduleEngine';

interface VehicleTooltipProps {
  viewMode: ViewMode;
  selected: SelectedEntity;
  vehicles: ActiveVehicle[];
  network: TransitNetwork;
  dayTrips: CompactTrip[];
  timeSec: number;
  onClose: () => void;
}

export const VehicleTooltip: React.FC<VehicleTooltipProps> = ({
  viewMode,
  selected,
  vehicles,
  network,
  dayTrips,
  timeSec,
  onClose,
}) => {
  if (!selected) return null;
  const theme = VIEW_THEMES[viewMode];

  if (selected.type === 'vehicle') {
    const vehicle = vehicles.find((v) => v.tripId === selected.tripId);
    if (!vehicle) return null;
    const palette = theme.colors[vehicle.category];

    return (
      <div className={`inspect-card inspect-card--${viewMode}`}>
        <div className="inspect-header">
          <div className="inspect-badge-row">
            <span
              className="inspect-route-pill"
              style={{ background: palette.stroke }}
            >
              {vehicle.routeCode}
            </span>
            <span className="inspect-operator">{vehicle.operatorJa}</span>
          </div>
          <button
            className="inspect-close"
            onClick={onClose}
            aria-label="Close inspector"
          >
            <X size={14} />
          </button>
        </div>

        <div className="inspect-title">
          <Navigation size={13} className="inspect-icon" />
          <div>
            <div className="inspect-dest-ja">{vehicle.headsignJa}</div>
            <div className="inspect-dest-en">For {vehicle.headsignEn}</div>
          </div>
        </div>

        <div className="inspect-grid">
          <div className="inspect-cell">
            <span className="inspect-label">
              {vehicle.status === 'dwelling' ? 'Stopped at' : 'Next Stop'}
            </span>
            <span className="inspect-val">{vehicle.nextStopNameJa}</span>
            <span className="inspect-sub">{vehicle.nextStopNameEn}</span>
          </div>
          <div className="inspect-cell inspect-cell--right">
            <span className="inspect-label">
              <Clock size={11} />{' '}
              {vehicle.status === 'dwelling' ? 'Departs' : 'Scheduled'}
            </span>
            <span className="inspect-time">
              {formatTimeHHMM(vehicle.nextScheduledSec)}
            </span>
            <span className={`inspect-status inspect-status--${vehicle.status}`}>
              {vehicle.status === 'dwelling' ? 'Boarding' : 'In Transit'}
            </span>
          </div>
        </div>
      </div>
    );
  }

  const stop = network.stops[selected.stopId];
  if (!stop) return null;

  // Group co-located sibling poles (e.g., platforms 1/2/3 at Center Kita bus rotary
  // or opposite-direction bus poles sharing the same stop name within 120m) so clicking
  // a bus station shows departures in ALL directions, not just one platform pole.
  const isSubwayClicked =
    !stop.isHub &&
    (stop.categories.includes('subway-blue') ||
      stop.categories.includes('subway-green')) &&
    !stop.categories.includes('bus-yokohama') &&
    !stop.categories.includes('bus-tokyu');

  const siblingStops = Object.values(network.stops).filter((other) => {
    if (other.id === stop.id) return true;
    if (stop.isHub) return false;
    const otherIsPureSubway =
      (other.categories.includes('subway-blue') ||
        other.categories.includes('subway-green')) &&
      !other.categories.includes('bus-yokohama') &&
      !other.categories.includes('bus-tokyu');
    if (isSubwayClicked !== otherIsPureSubway) return false;
    return (
      other.nameJa === stop.nameJa &&
      haversineMeters(stop.coord, other.coord) <= 140
    );
  });

  const siblingIdSet = new Set(siblingStops.map((s) => s.id));
  const combinedRouteIds = Array.from(
    new Set(siblingStops.flatMap((s) => s.routeIds))
  );

  const upcoming: {
    routeCode: string;
    category: ActiveVehicle['category'];
    headsignJa: string;
    depSec: number;
  }[] = [];

  for (const trip of dayTrips) {
    const route = network.routes[trip.routeId];
    if (!route) continue;
    // Skip the final stop of a trip (arrival/terminus, not a departure)
    for (let idx = 0; idx < trip.stops.length - 1; idx++) {
      const [stopId, , depSec] = trip.stops[idx];
      if (
        siblingIdSet.has(stopId) &&
        depSec >= timeSec &&
        depSec <= timeSec + 3600
      ) {
        upcoming.push({
          routeCode: route.code,
          category: route.category,
          headsignJa: trip.headsignJa,
          depSec,
        });
        break;
      }
    }
  }
  upcoming.sort((a, b) => a.depSec - b.depSec);
  const nextDepartures = upcoming.slice(0, 7);

  return (
    <div className={`inspect-card inspect-card--${viewMode}`}>
      <div className="inspect-header">
        <div className="inspect-badge-row">
          <MapPin size={14} />
          <span className="inspect-operator">
            {stop.code
              ? `Station ${stop.code}`
              : siblingStops.length > 1
              ? `Bus Stop · All Directions (${siblingStops.length} platforms)`
              : 'Bus Stop'}
          </span>
        </div>
        <button
          className="inspect-close"
          onClick={onClose}
          aria-label="Close inspector"
        >
          <X size={14} />
        </button>
      </div>

      <div className="inspect-stop-heading">
        <div className="inspect-dest-ja">{stop.nameJa}</div>
        <div className="inspect-dest-en">{stop.nameEn}</div>
      </div>

      <div className="inspect-routes-chips">
        {combinedRouteIds.map((rid) => {
          const r = network.routes[rid];
          if (!r) return null;
          return (
            <span
              key={rid}
              className="inspect-mini-chip"
              style={{
                borderColor: theme.colors[r.category].stroke,
                color: theme.colors[r.category].stroke,
              }}
            >
              {r.code}
            </span>
          );
        })}
      </div>

      <div className="inspect-departures">
        <div className="inspect-label">Next Scheduled Departures</div>
        {nextDepartures.length === 0 ? (
          <div className="inspect-empty">No departures within next 60 min</div>
        ) : (
          nextDepartures.map((item, idx) => (
            <div key={idx} className="inspect-dep-row">
              <span
                className="inspect-dep-badge"
                style={{ background: theme.colors[item.category].stroke }}
              >
                {item.routeCode}
              </span>
              <span className="inspect-dep-dest">{item.headsignJa}</span>
              <span className="inspect-dep-time">{formatTimeHHMM(item.depSec)}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
