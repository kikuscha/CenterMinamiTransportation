import type {
  DayTripsPayload,
  ServiceDay,
  TransitNetwork,
} from '../types/transit';

const tripsCache = new Map<ServiceDay, DayTripsPayload>();

const BASE = import.meta.env.BASE_URL || '/';
let activeDataVersion = String(Date.now());

export async function loadTransitNetwork(): Promise<TransitNetwork> {
  const res = await fetch(`${BASE}data/network.json?t=${Date.now()}`, {
    cache: 'reload',
  });
  if (!res.ok) {
    throw new Error(`Failed to load ${BASE}data/network.json (HTTP ${res.status})`);
  }
  const net = (await res.json()) as TransitNetwork;
  activeDataVersion = net.meta?.generatedAt || String(Date.now());
  tripsCache.clear();
  return net;
}

export async function loadTripsForDay(
  day: ServiceDay
): Promise<DayTripsPayload> {
  const cached = tripsCache.get(day);
  if (cached) return cached;

  const res = await fetch(
    `${BASE}data/trips-${day}.json?v=${encodeURIComponent(activeDataVersion)}`,
    { cache: 'reload' }
  );
  if (!res.ok) {
    throw new Error(`Failed to load ${BASE}data/trips-${day}.json (HTTP ${res.status})`);
  }
  const payload = (await res.json()) as DayTripsPayload;
  tripsCache.set(day, payload);
  return payload;
}
