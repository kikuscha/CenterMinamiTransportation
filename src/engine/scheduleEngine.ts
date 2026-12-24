import type {
  ActiveVehicle,
  CompactTrip,
  FilterState,
  LngLat,
  ServiceDay,
  Stop,
  StopPulse,
  TransitCategory,
  TransitNetwork,
  TransitRoute,
} from '../types/transit';

const EARTH_RADIUS_M = 6371000;

export function haversineMeters(a: LngLat, b: LngLat): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b[1] - a[1]);
  const dLng = toRad(b[0] - a[0]);
  const lat1 = toRad(a[1]);
  const lat2 = toRad(b[1]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

export function computeBearing(a: LngLat, b: LngLat): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const toDeg = (rad: number) => (rad * 180) / Math.PI;
  const lat1 = toRad(a[1]);
  const lat2 = toRad(b[1]);
  const dLng = toRad(b[0] - a[0]);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export interface RouteGeometryIndex {
  routeId: string;
  coords: LngLat[];
  cumDist: number[];
  totalDist: number;
}

export function buildPolylineGeometryIndex(
  id: string,
  coords: LngLat[]
): RouteGeometryIndex {
  const cumDist: number[] = [0];
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += haversineMeters(coords[i - 1], coords[i]);
    cumDist.push(total);
  }
  return {
    routeId: id,
    coords,
    cumDist,
    totalDist: total,
  };
}

export function buildRouteGeometryIndex(route: TransitRoute): RouteGeometryIndex {
  return buildPolylineGeometryIndex(route.id, route.coordinates);
}

export function sampleAlongPolyline(
  geom: RouteGeometryIndex,
  distMeters: number
): { coord: LngLat; bearing: number } {
  const clamped = Math.max(0, Math.min(geom.totalDist, distMeters));
  const { coords, cumDist } = geom;

  let lo = 0;
  let hi = cumDist.length - 2;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cumDist[mid + 1] < clamped) {
      lo = mid + 1;
    } else if (cumDist[mid] > clamped) {
      hi = mid - 1;
    } else {
      lo = mid;
      break;
    }
  }
  const idx = Math.max(0, Math.min(coords.length - 2, lo));
  const segStart = cumDist[idx];
  const segEnd = cumDist[idx + 1];
  const segLen = segEnd - segStart;
  const t = segLen > 0 ? (clamped - segStart) / segLen : 0;
  const a = coords[idx];
  const b = coords[idx + 1];
  const coord: LngLat = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const bearing = computeBearing(a, b);
  return { coord, bearing };
}

export function extractTrailSlice(
  geom: RouteGeometryIndex,
  headDist: number,
  trailLengthMeters: number,
  direction: 0 | 1
): LngLat[] {
  const tailDist =
    direction === 0
      ? Math.max(0, headDist - trailLengthMeters)
      : Math.min(geom.totalDist, headDist + trailLengthMeters);

  const steps = 10;
  const pts: LngLat[] = [];
  for (let i = 0; i <= steps; i++) {
    const frac = i / steps;
    const d = tailDist + (headDist - tailDist) * frac;
    pts.push(sampleAlongPolyline(geom, d).coord);
  }
  return pts;
}

function smoothTransitEase(u: number): number {
  const clamped = Math.max(0, Math.min(1, u));
  const smooth = clamped * clamped * (3 - 2 * clamped);
  return clamped * 0.72 + smooth * 0.28;
}

export class ScheduleEngine {
  private network: TransitNetwork;
  private geomIndex: Record<string, RouteGeometryIndex> = {};
  private tripsByDay: Partial<Record<ServiceDay, CompactTrip[]>> = {};
  private densityCache: Partial<Record<ServiceDay, number[]>> = {};

  constructor(network: TransitNetwork) {
    this.network = network;
    if (network.shapes) {
      for (const [shapeId, coords] of Object.entries(network.shapes)) {
        if (coords.length >= 2) {
          this.geomIndex[shapeId] = buildPolylineGeometryIndex(shapeId, coords);
        }
      }
    }
    for (const route of Object.values(network.routes)) {
      if (!this.geomIndex[route.id] && route.coordinates.length >= 2) {
        this.geomIndex[route.id] = buildRouteGeometryIndex(route);
      }
    }
  }

  setTripsForDay(day: ServiceDay, trips: CompactTrip[]) {
    this.tripsByDay[day] = trips;
    this.densityCache[day] = this.computeDensity(trips);
  }

  getTripsForDay(day: ServiceDay): CompactTrip[] {
    return this.tripsByDay[day] ?? [];
  }

  private computeDensity(trips: CompactTrip[]): number[] {
    const buckets = 96; // 15-min intervals across 24h
    const counts = new Array<number>(buckets).fill(0);
    for (let b = 0; b < buckets; b++) {
      const t = b * 900 + 450;
      let active = 0;
      for (let i = 0; i < trips.length; i++) {
        const st = trips[i].stops;
        if (st.length < 2) continue;
        const firstT = st[0][1];
        const lastT = st[st.length - 1][2];
        if (
          (t >= firstT && t <= lastT) ||
          (lastT > 86400 && t + 86400 >= firstT && t + 86400 <= lastT)
        ) {
          active++;
        }
      }
      counts[b] = active;
    }
    return counts;
  }

  getDensityCurve(day: ServiceDay): number[] {
    return this.densityCache[day] ?? [];
  }

  evaluate(
    serviceDay: ServiceDay,
    timeSec: number,
    filters: FilterState,
    hiddenRouteIds: Set<string>
  ): {
    vehicles: ActiveVehicle[];
    stopPulses: Map<string, StopPulse>;
    countsByCategory: Record<TransitCategory, number>;
    countsByRoute: Record<string, number>;
  } {
    const trips = this.tripsByDay[serviceDay] ?? [];
    const vehicles: ActiveVehicle[] = [];
    const stopPulses = new Map<string, StopPulse>();
    const countsByCategory: Record<TransitCategory, number> = {
      'subway-blue': 0,
      'subway-green': 0,
      'bus-yokohama': 0,
      'bus-tokyu': 0,
    };
    const countsByRoute: Record<string, number> = {};

    for (let i = 0; i < trips.length; i++) {
      const trip = trips[i];
      const route = this.network.routes[trip.routeId];
      if (!route) continue;
      if (!filters[route.category] || hiddenRouteIds.has(route.id)) continue;

      const st = trip.stops;
      if (st.length < 2) continue;

      const firstT = st[0][1];
      const lastT = st[st.length - 1][2];

      // Support late-night GTFS times > 24:00:00 (e.g., 24:15:00 shown at 00:15:00)
      let evalTime = timeSec;
      if (evalTime < firstT || evalTime > lastT) {
        if (lastT > 86400 && timeSec + 86400 >= firstT && timeSec + 86400 <= lastT) {
          evalTime = timeSec + 86400;
        } else {
          continue;
        }
      }

      const geom =
        (trip.shapeId ? this.geomIndex[trip.shapeId] : undefined) ??
        this.geomIndex[route.id];
      if (!geom) continue;

      const isSubway =
        route.category === 'subway-blue' || route.category === 'subway-green';
      const trailLength = isSubway ? 620 : 280;

      let status: 'moving' | 'dwelling' = 'moving';
      let distMeters = st[0][3];
      let currentStopId: string | undefined;
      let nextStopIdx = st.length - 1;

      for (let s = 0; s < st.length; s++) {
        const [stopId, arrSec, depSec, stopDist] = st[s];
        if (evalTime >= arrSec && evalTime <= depSec) {
          status = 'dwelling';
          distMeters = stopDist;
          currentStopId = stopId;
          nextStopIdx = Math.min(s + 1, st.length - 1);

          const dwellSpan = Math.max(1, depSec - arrSec);
          const dwellFrac = (evalTime - arrSec) / dwellSpan;
          const intensity = Math.sin(dwellFrac * Math.PI);
          const existing = stopPulses.get(stopId);
          if (!existing || intensity > existing.intensity) {
            stopPulses.set(stopId, {
              stopId,
              category: route.category,
              intensity: Math.max(0.35, intensity),
            });
          }
          break;
        }
        if (s < st.length - 1) {
          const next = st[s + 1];
          const nextArr = next[1];
          const nextDist = next[3];
          if (evalTime > depSec && evalTime < nextArr) {
            status = 'moving';
            const span = Math.max(1, nextArr - depSec);
            const u = smoothTransitEase((evalTime - depSec) / span);
            distMeters = stopDist + (nextDist - stopDist) * u;
            nextStopIdx = s + 1;
            break;
          }
        }
      }

      const sampled = sampleAlongPolyline(geom, distMeters);
      // Directional per-shape polylines always run forward (0..totalDist)
      const usesDedicatedShape = Boolean(trip.shapeId && this.geomIndex[trip.shapeId]);
      const effDir: 0 | 1 = usesDedicatedShape ? 0 : trip.dir;
      const bearing =
        effDir === 0 ? sampled.bearing : (sampled.bearing + 180) % 360;
      const trail =
        status === 'dwelling'
          ? extractTrailSlice(geom, distMeters, trailLength * 0.4, effDir)
          : extractTrailSlice(geom, distMeters, trailLength, effDir);

      const nextStopTuple = st[nextStopIdx];
      const nextStopObj: Stop | undefined = this.network.stops[nextStopTuple[0]];

      countsByCategory[route.category]++;
      countsByRoute[route.id] = (countsByRoute[route.id] ?? 0) + 1;

      vehicles.push({
        tripId: trip.id,
        routeId: route.id,
        routeCode: route.code,
        category: route.category,
        operatorEn: route.operatorEn,
        operatorJa: route.operatorJa,
        direction: trip.dir,
        coord: sampled.coord,
        bearing,
        trail,
        status,
        headsignJa: trip.headsignJa,
        headsignEn: trip.headsignEn,
        currentStopId,
        nextStopId: nextStopTuple[0],
        nextStopNameJa: nextStopObj?.nameJa ?? nextStopTuple[0],
        nextStopNameEn: nextStopObj?.nameEn ?? nextStopTuple[0],
        nextScheduledSec:
          status === 'dwelling'
            ? st[Math.max(0, nextStopIdx - 1)][2]
            : nextStopTuple[1],
        progress: (evalTime - firstT) / Math.max(1, lastT - firstT),
      });
    }

    return { vehicles, stopPulses, countsByCategory, countsByRoute };
  }
}

export function formatTimeHHMMSS(seconds: number): string {
  const norm = ((Math.floor(seconds) % 86400) + 86400) % 86400;
  const h = Math.floor(norm / 3600);
  const m = Math.floor((norm % 3600) / 60);
  const s = norm % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatTimeHHMM(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const h = Math.floor(clamped / 3600) % 24;
  const m = Math.floor((clamped % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
