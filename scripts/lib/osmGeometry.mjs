import fs from 'node:fs/promises';
import path from 'node:path';

const OVERPASS_ENDPOINTS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const OSRM_BASE = 'https://router.project-osrm.org/route/v1';

export function roundCoord([lng, lat], decimals = 5) {
  const f = 10 ** decimals;
  return [Math.round(lng * f) / f, Math.round(lat * f) / f];
}

export function haversineMeters(a, b) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(b[1] - a[1]);
  const dLng = toRad(b[0] - a[0]);
  const lat1 = toRad(a[1]);
  const lat2 = toRad(b[1]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

/** Ramer-Douglas-Peucker simplification in degrees (tolerance ~0.00004 ≈ 4m) */
export function simplifyPolyline(coords, tolerance = 0.00004) {
  if (coords.length <= 2) return coords.map((c) => roundCoord(c));

  const sqTol = tolerance * tolerance;
  function sqSegDist(p, a, b) {
    let x = a[0];
    let y = a[1];
    let dx = b[0] - x;
    let dy = b[1] - y;
    if (dx !== 0 || dy !== 0) {
      const t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy);
      if (t > 1) {
        x = b[0];
        y = b[1];
      } else if (t > 0) {
        x += dx * t;
        y += dy * t;
      }
    }
    dx = p[0] - x;
    dy = p[1] - y;
    return dx * dx + dy * dy;
  }

  function step(pts, first, last, out) {
    let maxDist = sqTol;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const d = sqSegDist(pts[i], pts[first], pts[last]);
      if (d > maxDist) {
        index = i;
        maxDist = d;
      }
    }
    if (index > -1) {
      if (index - first > 1) step(pts, first, index, out);
      out.push(pts[index]);
      if (last - index > 1) step(pts, index, last, out);
    }
  }

  const simplified = [coords[0]];
  step(coords, 0, coords.length - 1, simplified);
  simplified.push(coords[coords.length - 1]);
  return simplified.map((c) => roundCoord(c));
}

export async function queryOverpass(query) {
  let lastErr = null;
  for (const url of OVERPASS_ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'User-Agent': 'CenterMinamiTransportation/1.0',
        },
        body: 'data=' + encodeURIComponent(query),
        signal: AbortSignal.timeout(28000),
      });
      if (!res.ok) {
        throw new Error(`Overpass HTTP ${res.status}`);
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error('Overpass query failed');
}

/**
 * Stitch unordered/partially-ordered OSM way geometries into a single continuous polyline
 * connecting startCoord -> endCoord.
 */
export function stitchWaysBetween(ways, startCoord, endCoord) {
  if (!ways.length) return [];

  // Convert each way geometry [{lat, lon}] into [[lng, lat]]
  const segments = ways
    .map((w) => (w.geometry || []).map((p) => [p.lon, p.lat]))
    .filter((seg) => seg.length >= 2);

  if (!segments.length) return [];

  // Deduplicate identical/overlapping opposite-track segments using midpoint grid
  const uniqueSegs = [];
  const seenKeys = new Set();
  for (const seg of segments) {
    const mid = seg[Math.floor(seg.length / 2)];
    const a = seg[0];
    const b = seg[seg.length - 1];
    const key1 = `${Math.round(a[0] * 2000)},${Math.round(a[1] * 2000)}-${Math.round(b[0] * 2000)},${Math.round(b[1] * 2000)}`;
    const key2 = `${Math.round(b[0] * 2000)},${Math.round(b[1] * 2000)}-${Math.round(a[0] * 2000)},${Math.round(a[1] * 2000)}`;
    const midKey = `${Math.round(mid[0] * 2500)},${Math.round(mid[1] * 2500)}`;
    if (seenKeys.has(key1) || seenKeys.has(key2) || seenKeys.has(midKey)) continue;
    seenKeys.add(key1);
    seenKeys.add(midKey);
    uniqueSegs.push(seg);
  }

  // Pick segment whose endpoint is closest to startCoord
  let bestIdx = 0;
  let bestReverse = false;
  let bestDist = Infinity;
  for (let i = 0; i < uniqueSegs.length; i++) {
    const seg = uniqueSegs[i];
    const d0 = haversineMeters(startCoord, seg[0]);
    const d1 = haversineMeters(startCoord, seg[seg.length - 1]);
    if (d0 < bestDist) {
      bestDist = d0;
      bestIdx = i;
      bestReverse = false;
    }
    if (d1 < bestDist) {
      bestDist = d1;
      bestIdx = i;
      bestReverse = true;
    }
  }

  const used = new Set([bestIdx]);
  const stitched = bestReverse
    ? [...uniqueSegs[bestIdx]].reverse()
    : [...uniqueSegs[bestIdx]];

  while (used.size < uniqueSegs.length) {
    const tail = stitched[stitched.length - 1];
    if (haversineMeters(tail, endCoord) < 120) break;

    let nextIdx = -1;
    let nextRev = false;
    let nextDist = Infinity;

    for (let i = 0; i < uniqueSegs.length; i++) {
      if (used.has(i)) continue;
      const seg = uniqueSegs[i];
      const d0 = haversineMeters(tail, seg[0]);
      const d1 = haversineMeters(tail, seg[seg.length - 1]);
      if (d0 < nextDist) {
        nextDist = d0;
        nextIdx = i;
        nextRev = false;
      }
      if (d1 < nextDist) {
        nextDist = d1;
        nextIdx = i;
        nextRev = true;
      }
    }

    if (nextIdx === -1 || nextDist > 850) break;
    used.add(nextIdx);
    const chosen = nextRev
      ? [...uniqueSegs[nextIdx]].reverse()
      : uniqueSegs[nextIdx];
    for (let k = 1; k < chosen.length; k++) {
      stitched.push(chosen[k]);
    }
  }

  return stitched;
}

/**
 * Trim a polyline between nearest vertices to startCoord and endCoord.
 */
export function trimPolyline(coords, startCoord, endCoord) {
  if (coords.length < 2) return coords;
  let sIdx = 0;
  let eIdx = coords.length - 1;
  let sBest = Infinity;
  let eBest = Infinity;
  for (let i = 0; i < coords.length; i++) {
    const ds = haversineMeters(coords[i], startCoord);
    const de = haversineMeters(coords[i], endCoord);
    if (ds < sBest) {
      sBest = ds;
      sIdx = i;
    }
    if (de < eBest) {
      eBest = de;
      eIdx = i;
    }
  }
  const sliced =
    sIdx <= eIdx
      ? coords.slice(sIdx, eIdx + 1)
      : coords.slice(eIdx, sIdx + 1).reverse();
  return sliced.length >= 2 ? sliced : coords;
}

function polylineLengthMeters(coords) {
  let len = 0;
  for (let i = 1; i < coords.length; i++) {
    len += haversineMeters(coords[i - 1], coords[i]);
  }
  return len;
}

/** Remove out-and-back hairpin/Z-reversal spikes (< 280m) at OSRM segment stitch joints */
export function stripHairpinSpikes(coords) {
  if (coords.length < 4) return coords;
  const out = [...coords];
  for (let pass = 0; pass < 30; pass++) {
    let changed = false;
    for (let i = 1; i < out.length - 1; i++) {
      const a = out[i - 1];
      const b = out[i];
      const c = out[i + 1];
      const d1 = haversineMeters(a, b);
      const d2 = haversineMeters(b, c);
      if (d1 < 1 || d2 < 1) {
        out.splice(i, 1);
        changed = true;
        break;
      }
      const v1x = b[0] - a[0];
      const v1y = b[1] - a[1];
      const v2x = c[0] - b[0];
      const v2y = c[1] - b[1];
      const cos =
        (v1x * v2x + v1y * v2y) /
        (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y));
      if (cos < -0.94 && Math.min(d1, d2) < 180) {
        out.splice(i, 1);
        changed = true;
        break;
      }
    }
    if (!changed) break;
  }
  return out;
}

async function fetchOsrmSegment(a, b, profile = 'driving') {
  const coordStr = `${a[0].toFixed(5)},${a[1].toFixed(5)};${b[0].toFixed(5)},${b[1].toFixed(5)}`;
  const url = `${OSRM_BASE}/${profile}/${coordStr}?overview=full&geometries=geojson`;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'CenterMinamiTransportation/1.0' },
      signal: AbortSignal.timeout(12000),
    });
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, 800 * attempt));
      continue;
    }
    if (!res.ok) throw new Error(`OSRM ${profile} HTTP ${res.status}`);
    const json = await res.json();
    const geom = json?.routes?.[0]?.geometry?.coordinates;
    if (!Array.isArray(geom) || geom.length < 2) {
      throw new Error('OSRM empty geometry');
    }
    return geom;
  }
  throw new Error(`OSRM ${profile} exceeded retries`);
}

/**
 * Route bus stop-by-stop cleanly without divided-road U-turn / bungee loops
 * AND without falling back to straight lines across buildings.
 */
export async function routeBusStopsCleanly(waypoints) {
  if (waypoints.length < 2) return waypoints.map((c) => roundCoord(c));

  const stitched = [];
  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    const airDist = haversineMeters(a, b);
    let bestSeg = [a, b];

    if (airDist >= 20) {
      let drivingSeg = null;
      let drivingLen = Infinity;
      try {
        drivingSeg = await fetchOsrmSegment(a, b, 'driving');
        drivingLen = polylineLengthMeters(drivingSeg);
      } catch {
        // try foot
      }

      const maxCleanDriving = Math.max(airDist * 1.65, airDist + 180);
      if (drivingSeg && drivingLen <= maxCleanDriving) {
        bestSeg = drivingSeg;
      } else {
        let footSeg = null;
        let footLen = Infinity;
        try {
          footSeg = await fetchOsrmSegment(a, b, 'foot');
          footLen = polylineLengthMeters(footSeg);
        } catch {
          // ignore
        }

        // Always choose a real street path (shorter of foot vs driving) rather than a straight cut!
        if (footSeg && footLen <= drivingLen) {
          bestSeg = footSeg;
        } else if (drivingSeg) {
          bestSeg = drivingSeg;
        } else if (footSeg) {
          bestSeg = footSeg;
        }
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    if (stitched.length === 0) {
      stitched.push(...bestSeg);
    } else {
      for (let k = 1; k < bestSeg.length; k++) {
        stitched.push(bestSeg[k]);
      }
    }
  }

  return simplifyPolyline(stripHairpinSpikes(stitched), 0.000022);
}

/**
 * Snap an ordered sequence of road waypoints/stops to real streets using OSRM.
 * Falls back cleanly to input waypoints if offline or rate-limited.
 */
export async function routeAlongRoadsOSRM(waypoints) {
  if (waypoints.length < 2) return waypoints;
  const coordStr = waypoints.map(([lng, lat]) => `${lng.toFixed(5)},${lat.toFixed(5)}`).join(';');
  const url = `${OSRM_BASE}/driving/${coordStr}?overview=full&geometries=geojson&continue_straight=true`;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'CenterMinamiTransportation/1.0' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(`OSRM HTTP ${res.status}`);
    }
    const json = await res.json();
    const geom = json?.routes?.[0]?.geometry?.coordinates;
    if (Array.isArray(geom) && geom.length >= 2) {
      return simplifyPolyline(geom, 0.000035);
    }
  } catch (err) {
    console.warn(`[OSRM fallback] ${err.message}`);
  }
  return waypoints.map((c) => roundCoord(c));
}

export async function loadGeometryCache(cachePath) {
  try {
    const raw = await fs.readFile(cachePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export async function saveGeometryCache(cachePath, cacheObj) {
  await fs.mkdir(path.dirname(cachePath), { recursive: true });
  await fs.writeFile(cachePath, JSON.stringify(cacheObj, null, 2), 'utf8');
}
