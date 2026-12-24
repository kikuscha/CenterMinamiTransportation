/**
 * Official ODPT v4 Sync & Ingestion Pipeline for Center Minami Station
 *
 * Pulls live official transit data using ODPT_API_KEY in .env:
 *   1. Yokohama Municipal Subway (Blue Line cut off at Shin-Yokohama B25, Green Line G01–G10)
 *   2. Yokohama Municipal Bus (all local routes serving Center Minami, with official ug:region street shapes)
 *   3. Tokyu Bus (all local fixed-route buses serving Center Minami, strictly excluding Kuukou airport buses)
 *
 * Outputs normalized production JSON files to public/data/:
 *   - network.json
 *   - trips-weekday.json
 *   - trips-saturday.json
 *   - trips-holiday.json
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import 'dotenv/config';
import {
  haversineMeters,
  loadGeometryCache,
  roundCoord,
  routeAlongRoadsOSRM,
  routeBusStopsCleanly,
  saveGeometryCache,
  simplifyPolyline,
  stripHairpinSpikes,
} from './lib/osmGeometry.mjs';
import { routeStopsOnOsmWayGraph } from './lib/osmRoadGraph.mjs';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'public', 'data');
const CACHE_PATH = path.join(ROOT, 'data', 'cache', 'odpt-osrm-cache.json');
const OSM_RAILS_PATH = path.join(ROOT, 'data', 'cache', 'osm-real-rails.json');
const RAW_CACHE_DIR = path.join(ROOT, 'data', 'raw', 'odpt-v4');

const TOKEN = (process.env.ODPT_API_KEY || process.env.ODPT_CONSUMER_KEY || '').trim();
if (!TOKEN) {
  console.error('Missing ODPT_API_KEY in .env');
  process.exit(1);
}

const FULL_BLUE_LINE = process.argv.includes('--full-blue-line');
const CENTER_MINAMI_COORD = [139.5735, 35.545];
const EXCLUDE_REGEX = /Kuukou|空港|羽田|成田|リムジン|高速|深夜急行|Airport|Limousine|Highway/i;

function toHalfWidth(str) {
  return String(str || '')
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
    .trim();
}

function parseTimeSec(raw, isMidnight = false) {
  if (!raw) return null;
  const parts = String(raw).trim().split(':').map(Number);
  if (parts.length < 2 || parts.some(Number.isNaN)) return null;
  let sec = parts[0] * 3600 + parts[1] * 60 + (parts[2] || 0);
  if (isMidnight && sec < 4 * 3600) {
    sec += 86400;
  }
  return sec;
}

function mapCalendarToDays(calUri) {
  const s = String(calUri || '');
  if (/SaturdayHoliday/i.test(s)) return ['saturday', 'holiday'];
  if (/Weekday/i.test(s)) return ['weekday'];
  if (/Saturday/i.test(s)) return ['saturday'];
  if (/Holiday|Sunday/i.test(s)) return ['holiday'];
  return [];
}

function computeCumDist(coords) {
  const cum = [0];
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += haversineMeters(coords[i - 1], coords[i]);
    cum.push(total);
  }
  return { cum, total };
}

/**
 * Project ordered stop coordinates monotonically onto a shape polyline so buses
 * never jump backwards even on loops or self-intersecting routes.
 */
function projectStopsMonotonic(stopCoords, shapeCoords) {
  const { cum, total } = computeCumDist(shapeCoords);
  const dists = [];
  let minSegIdx = 0;

  for (let s = 0; s < stopCoords.length; s++) {
    const pt = stopCoords[s];
    // For the final stop of a loop, allow matching near the end of the polyline
    const isLast = s === stopCoords.length - 1;
    const searchStart = isLast ? Math.max(minSegIdx, Math.floor(shapeCoords.length * 0.5)) : minSegIdx;

    let bestSq = Infinity;
    let bestAlong = dists.length ? dists[dists.length - 1] : 0;
    let bestSeg = searchStart;

    for (let i = searchStart; i < shapeCoords.length - 1; i++) {
      const [ax, ay] = shapeCoords[i];
      const [bx, by] = shapeCoords[i + 1];
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      const t =
        lenSq > 0
          ? Math.max(0, Math.min(1, ((pt[0] - ax) * dx + (pt[1] - ay) * dy) / lenSq))
          : 0;
      const px = ax + t * dx;
      const py = ay + t * dy;
      const dSq = (pt[0] - px) ** 2 + (pt[1] - py) ** 2;
      if (dSq < bestSq) {
        bestSq = dSq;
        bestAlong = cum[i] + t * (cum[i + 1] - cum[i]);
        bestSeg = i;
      }
    }

    // If best match was suspiciously far (> 350m), retry across entire remaining curve
    if (Math.sqrt(bestSq) * 111000 > 350 && searchStart > 0) {
      for (let i = 0; i < shapeCoords.length - 1; i++) {
        const [ax, ay] = shapeCoords[i];
        const [bx, by] = shapeCoords[i + 1];
        const dx = bx - ax;
        const dy = by - ay;
        const lenSq = dx * dx + dy * dy;
        const t =
          lenSq > 0
            ? Math.max(0, Math.min(1, ((pt[0] - ax) * dx + (pt[1] - ay) * dy) / lenSq))
            : 0;
        const px = ax + t * dx;
        const py = ay + t * dy;
        const dSq = (pt[0] - px) ** 2 + (pt[1] - py) ** 2;
        const along = cum[i] + t * (cum[i + 1] - cum[i]);
        if (dSq < bestSq && along >= (dists[dists.length - 1] ?? 0)) {
          bestSq = dSq;
          bestAlong = along;
          bestSeg = i;
        }
      }
    }

    const prev = dists.length ? dists[dists.length - 1] : 0;
    const clamped = Math.max(prev, Math.min(total, bestAlong));
    dists.push(Math.round(clamped));
    minSegIdx = bestSeg;
  }

  return dists;
}

function shapeFingerprint(coords) {
  if (!coords.length) return '';
  const first = coords[0];
  const mid = coords[Math.floor(coords.length / 2)];
  const last = coords[coords.length - 1];
  return `${coords.length}:${first[0].toFixed(4)},${first[1].toFixed(4)}:${mid[0].toFixed(4)},${mid[1].toFixed(4)}:${last[0].toFixed(4)},${last[1].toFixed(4)}`;
}

/**
 * Build gentle, zero-overshoot subway track curves using Chaikin corner-cutting
 * so parallel corridors (Center Minami <-> Center Kita) never bow or cross each other.
 */
function smoothGentleRail(points, passes = 2) {
  let pts = points.slice();
  for (let p = 0; p < passes; p++) {
    const next = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      next.push([a[0] * 0.78 + b[0] * 0.22, a[1] * 0.78 + b[1] * 0.22]);
      next.push([a[0] * 0.22 + b[0] * 0.78, a[1] * 0.22 + b[1] * 0.78]);
    }
    next.push(pts[pts.length - 1]);
    pts = next;
  }
  return pts.map((c) => roundCoord(c));
}

/**
 * Insert parallel corridor guide points between Center Minami and Center Kita
 * (Blue Line on the SE pair of tracks, Green Line on the NW pair of tracks,
 * matching the real quad-track viaduct) so the two lines run cleanly side-by-side.
 */
function buildSubwayTrackCoords(isBlue, orderedStations, stationByUri) {
  // Perpendicular ~26m offset vector along the Center Minami -> Center Kita corridor
  // Green Line = NW side (-0.00026, +0.00014); Blue Line = SE side (+0.00026, -0.00014)
  const offLng = isBlue ? 0.00026 : -0.00026;
  const offLat = isBlue ? -0.00014 : 0.00014;

  const cmObj = stationByUri.get(
    isBlue
      ? 'odpt.Station:YokohamaMunicipal.Blue.CenterMinami'
      : 'odpt.Station:YokohamaMunicipal.Green.CenterMinami'
  );
  const ckObj = stationByUri.get(
    isBlue
      ? 'odpt.Station:YokohamaMunicipal.Blue.CenterKita'
      : 'odpt.Station:YokohamaMunicipal.Green.CenterKita'
  );

  const cmCoord = cmObj
    ? [Number(cmObj['geo:long']) + offLng, Number(cmObj['geo:lat']) + offLat]
    : null;
  const ckCoord = ckObj
    ? [Number(ckObj['geo:long']) + offLng, Number(ckObj['geo:lat']) + offLat]
    : null;

  const pts = [];
  for (let i = 0; i < orderedStations.length; i++) {
    const uri = orderedStations[i]['odpt:station'];
    const stObj = stationByUri.get(uri);
    if (!stObj) continue;

    if (uri.endsWith('.CenterMinami') && cmCoord) {
      pts.push(cmCoord);
      // Add parallel midpoint along the shared straight viaduct toward Center Kita
      if (
        ckCoord &&
        i + 1 < orderedStations.length &&
        orderedStations[i + 1]['odpt:station'].endsWith('.CenterKita')
      ) {
        pts.push([
          cmCoord[0] * 0.72 + ckCoord[0] * 0.28,
          cmCoord[1] * 0.72 + ckCoord[1] * 0.28,
        ]);
        pts.push([
          cmCoord[0] * 0.28 + ckCoord[0] * 0.72,
          cmCoord[1] * 0.28 + ckCoord[1] * 0.72,
        ]);
      }
    } else if (uri.endsWith('.CenterKita') && ckCoord) {
      pts.push(ckCoord);
    } else {
      pts.push([Number(stObj['geo:long']), Number(stObj['geo:lat'])]);
    }
  }

  return smoothGentleRail(pts, 2);
}

const REFRESH_API = process.argv.includes('--refresh');

async function fetchOdpt(endpoint, params = {}) {
  const qs = new URLSearchParams({ ...params, 'acl:consumerKey': TOKEN });
  const cacheKey = `${endpoint}_${Object.entries(params)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')}`.replace(/[^a-zA-Z0-9_.-]/g, '_');
  const cacheFile = path.join(RAW_CACHE_DIR, `${cacheKey}.json`);

  if (!REFRESH_API) {
    try {
      const cached = await fs.readFile(cacheFile, 'utf8');
      return JSON.parse(cached);
    } catch {
      // cache miss
    }
  }

  const url = `https://api.odpt.org/api/v4/${endpoint}?${qs.toString()}`;
  let attempt = 0;
  while (attempt < 8) {
    attempt++;
    const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (res.status === 429 || res.status >= 500) {
      const retryAfter = Number(res.headers.get('retry-after'));
      const waitMs =
        !Number.isNaN(retryAfter) && retryAfter > 0
          ? retryAfter * 1000 + 500
          : Math.min(20000, 4000 * attempt);
      console.warn(`  [ODPT ${res.status}] Waiting ${Math.round(waitMs / 1000)}s before retry ${attempt}/8...`);
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    if (!res.ok) {
      throw new Error(`ODPT ${endpoint} failed with HTTP ${res.status}`);
    }
    const json = await res.json();
    await fs.writeFile(cacheFile, JSON.stringify(json), 'utf8');
    // Polite pacing only on live network fetches
    await new Promise((r) => setTimeout(r, 650));
    return json;
  }
  throw new Error(`ODPT ${endpoint} exceeded retries`);
}

async function batchPromises(items, concurrency, delayMs, fn) {
  const results = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const cur = idx++;
      results[cur] = await fn(items[cur], cur);
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, worker)
  );
  return results;
}

async function main() {
  await fs.mkdir(RAW_CACHE_DIR, { recursive: true });
  await fs.mkdir(OUT_DIR, { recursive: true });
  const osrmCache = await loadGeometryCache(CACHE_PATH);
  let osmRealData = { rails: {}, tokyuOsm: {} };
  try {
    osmRealData = JSON.parse(await fs.readFile(OSM_RAILS_PATH, 'utf8'));
    console.log(
      `Loaded surveyed OSM real rail tracks (${Object.keys(osmRealData.rails || {}).length}) & Tokyu road graphs (${Object.keys(osmRealData.tokyuOsm || {}).length})`
    );
  } catch {
    console.warn('No osm-real-rails.json cache found; run `node scripts/fetch-real-osm-rails.mjs` first for exact surveyed rail tracks.');
  }

  const stopsOut = {};
  const shapesOut = {};
  const shapeDedupe = new Map(); // fingerprint -> shapeId
  const routesOut = {};
  const tripsOut = { weekday: [], saturday: [], holiday: [] };

  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  function extendBounds(coords) {
    for (const [lng, lat] of coords) {
      if (lng < minLng) minLng = lng;
      if (lat < minLat) minLat = lat;
      if (lng > maxLng) maxLng = lng;
      if (lat > maxLat) maxLat = lat;
    }
  }

  function registerShape(preferredId, rawCoords) {
    const clean = simplifyPolyline(rawCoords, 0.000025);
    const fp = shapeFingerprint(clean);
    if (shapeDedupe.has(fp)) {
      return shapeDedupe.get(fp);
    }
    shapesOut[preferredId] = clean;
    shapeDedupe.set(fp, preferredId);
    extendBounds(clean);
    return preferredId;
  }

  function registerStop({ id, nameJa, nameEn, code, coord, isHub, category, routeId }) {
    if (!stopsOut[id]) {
      stopsOut[id] = {
        id,
        nameJa,
        nameEn: nameEn || nameJa,
        code,
        coord: roundCoord(coord),
        isHub: Boolean(isHub),
        categories: [],
        routeIds: [],
      };
    }
    if (code && !stopsOut[id].code) stopsOut[id].code = code;
    if (isHub) stopsOut[id].isHub = true;
    if (!stopsOut[id].categories.includes(category)) {
      stopsOut[id].categories.push(category);
    }
    if (!stopsOut[id].routeIds.includes(routeId)) {
      stopsOut[id].routeIds.push(routeId);
    }
  }

  // =========================================================================
  // 1. YOKOHAMA MUNICIPAL SUBWAY (BLUE LINE B32–B25 & GREEN LINE G01–G10)
  // =========================================================================
  console.log('\n[1/3] Fetching Yokohama Municipal Subway (Blue & Green Lines)...');
  const [railways, stations] = await Promise.all([
    fetchOdpt('odpt:Railway', { 'odpt:operator': 'odpt.Operator:YokohamaMunicipal' }),
    fetchOdpt('odpt:Station', { 'odpt:operator': 'odpt.Operator:YokohamaMunicipal' }),
  ]);

  const stationByUri = new Map();
  for (const st of stations) {
    stationByUri.set(st['owl:sameAs'], st);
  }

  for (const rw of railways) {
    const rwUri = rw['owl:sameAs'];
    const isBlue = rwUri.endsWith('.Blue');
    const isGreen = rwUri.endsWith('.Green');
    if (!isBlue && !isGreen) continue;

    const category = isBlue ? 'subway-blue' : 'subway-green';
    const routeId = isBlue ? 'subway-blue' : 'subway-green';
    const routeCode = isBlue ? 'B' : 'G';

    // Order stations (Blue Line: B01 Shonandai -> B32 Azamino; keep B25 Shin-Yokohama -> B32 Azamino)
    let ordered = (rw['odpt:stationOrder'] || [])
      .slice()
      .sort((a, b) => a['odpt:index'] - b['odpt:index']);

    if (isBlue && !FULL_BLUE_LINE) {
      const syIdx = ordered.findIndex((o) =>
        o['odpt:station'].endsWith('.ShinYokohama')
      );
      const azIdx = ordered.findIndex((o) =>
        o['odpt:station'].endsWith('.Azamino')
      );
      if (syIdx !== -1 && azIdx !== -1) {
        const lo = Math.min(syIdx, azIdx);
        const hi = Math.max(syIdx, azIdx);
        ordered = ordered.slice(lo, hi + 1);
      }
    }

    const allowedStationSet = new Set(ordered.map((o) => o['odpt:station']));
    const stationOrderIdx = new Map();
    ordered.forEach((o, idx) => stationOrderIdx.set(o['odpt:station'], idx));

    for (const o of ordered) {
      const stObj = stationByUri.get(o['odpt:station']);
      if (!stObj) continue;
      const isCM = o['odpt:station'].endsWith('.CenterMinami');
      const isCK = o['odpt:station'].endsWith('.CenterKita');
      const normId = isCM
        ? 'center-minami'
        : isCK
        ? 'center-kita'
        : `sub:${stObj['odpt:stationCode'] || o['odpt:station'].split('.').pop()}`;

      const coord = [Number(stObj['geo:long']), Number(stObj['geo:lat'])];

      registerStop({
        id: normId,
        nameJa: isCM
          ? 'センター南駅'
          : `${stObj['dc:title'] || o['odpt:stationTitle']?.ja}駅`,
        nameEn: isCM
          ? 'Center Minami'
          : stObj['odpt:stationTitle']?.en || o['odpt:stationTitle']?.en || stObj['dc:title'],
        code: isCM ? 'B29 / G04' : isCK ? 'B30 / G05' : stObj['odpt:stationCode'],
        coord,
        isHub: isCM,
        category,
        routeId,
      });
    }

    const forwardCoords =
      osmRealData.rails?.[`${routeId}:fwd`]?.length >= 10
        ? osmRealData.rails[`${routeId}:fwd`]
        : buildSubwayTrackCoords(isBlue, ordered, stationByUri);
    const reverseCoords =
      osmRealData.rails?.[`${routeId}:rev`]?.length >= 10
        ? osmRealData.rails[`${routeId}:rev`]
        : [...forwardCoords].reverse();
    const fwdShapeId = registerShape(`${routeId}:fwd`, forwardCoords);
    const revShapeId = registerShape(`${routeId}:rev`, reverseCoords);

    routesOut[routeId] = {
      id: routeId,
      code: routeCode,
      nameJa: rw['dc:title'] || (isBlue ? 'ブルーライン' : 'グリーンライン'),
      nameEn: isBlue
        ? 'Subway Blue Line (Azamino – Shin-Yokohama)'
        : 'Subway Green Line (Nakayama – Hiyoshi)',
      operatorJa: '横浜市交通局',
      operatorEn: 'Yokohama Municipal Subway',
      category,
      shapeIds: [fwdShapeId],
      coordinates: shapesOut[fwdShapeId],
      headsignForwardJa: isBlue ? 'あざみ野方面' : '日吉方面',
      headsignForwardEn: isBlue ? 'Azamino' : 'Hiyoshi',
      headsignReverseJa: isBlue ? '新横浜・湘南台方面' : '中山方面',
      headsignReverseEn: isBlue ? 'Shin-Yokohama / Shonandai' : 'Nakayama',
      bidirectional: true,
    };

    const timetables = await fetchOdpt('odpt:TrainTimetable', {
      'odpt:railway': rwUri,
    });
    console.log(`  ${routeId}: ${timetables.length} official train timetables`);

    const fwdCum = computeCumDist(shapesOut[fwdShapeId]);
    const revCum = computeCumDist(shapesOut[revShapeId]);

    for (const tt of timetables) {
      const days = mapCalendarToDays(tt['odpt:calendar']);
      if (!days.length) continue;

      const objs = tt['odpt:trainTimetableObject'] || [];
      const filtered = [];
      let servesCM = false;

      for (const obj of objs) {
        const stUri = obj['odpt:departureStation'] || obj['odpt:arrivalStation'];
        if (!stUri || !allowedStationSet.has(stUri)) continue;
        if (stUri.endsWith('.CenterMinami')) servesCM = true;

        const stObj = stationByUri.get(stUri);
        if (!stObj) continue;
        const isCM = stUri.endsWith('.CenterMinami');
        const isCK = stUri.endsWith('.CenterKita');
        const normId = isCM
          ? 'center-minami'
          : isCK
          ? 'center-kita'
          : `sub:${stObj['odpt:stationCode'] || stUri.split('.').pop()}`;

        const rawArr = obj['odpt:arrivalTime'] || obj['odpt:departureTime'];
        const rawDep = obj['odpt:departureTime'] || obj['odpt:arrivalTime'];
        let arrSec = parseTimeSec(rawArr, false);
        let depSec = parseTimeSec(rawDep, false);
        if (arrSec === null || depSec === null) continue;

        // Handle post-midnight trains (00:00 - 03:30)
        if (arrSec < 4 * 3600) arrSec += 86400;
        if (depSec < 4 * 3600) depSec += 86400;
        if (depSec <= arrSec) depSec = arrSec + 25; // Realistic station dwell

        filtered.push({
          stationUri: stUri,
          orderIdx: stationOrderIdx.get(stUri) ?? 0,
          stopId: normId,
          arrSec,
          depSec,
          coord: [Number(stObj['geo:long']), Number(stObj['geo:lat'])],
        });
      }

      if (!servesCM || filtered.length < 2) continue;

      // Exact direction from official station index order (fixes reverse trains!)
      const isFwd = filtered[filtered.length - 1].orderIdx > filtered[0].orderIdx;
      const chosenShapeId = isFwd ? fwdShapeId : revShapeId;
      const chosenShape = shapesOut[chosenShapeId];
      const stopDists = projectStopsMonotonic(
        filtered.map((f) => f.coord),
        chosenShape
      );

      // Ensure strictly monotonic times
      const destUri = (tt['odpt:destinationStation'] || [])[0];
      const destObj = destUri ? stationByUri.get(destUri) : null;
      const headsignJa = destObj
        ? `${destObj['dc:title']} 方面`
        : isFwd
        ? routesOut[routeId].headsignForwardJa
        : routesOut[routeId].headsignReverseJa;
      const headsignEn =
        destObj?.['odpt:stationTitle']?.en ||
        (isFwd
          ? routesOut[routeId].headsignForwardEn
          : routesOut[routeId].headsignReverseEn);

      const compactStops = filtered.map((f, idx) => [
        f.stopId,
        f.arrSec,
        f.depSec,
        stopDists[idx],
      ]);

      for (const day of days) {
        tripsOut[day].push({
          id: `${tt['owl:sameAs']}:${day}`,
          routeId,
          shapeId: chosenShapeId,
          dir: isFwd ? 0 : 1,
          headsignJa,
          headsignEn,
          stops: compactStops,
        });
      }
    }
    void fwdCum;
    void revCum;
  }

  // =========================================================================
  // 2. YOKOHAMA MUNICIPAL BUS (Official ug:region street-exact shapes + timetables)
  // =========================================================================
  console.log('\n[2/3] Fetching Yokohama Municipal Bus patterns, stops & timetables...');
  const [ymCmPoles, ymAllPoles] = await Promise.all([
    fetchOdpt('odpt:BusstopPole', {
      'dc:title': 'センター南駅',
      'odpt:operator': 'odpt.Operator:YokohamaMunicipal',
    }),
    fetchOdpt('odpt:BusstopPole', {
      'odpt:operator': 'odpt.Operator:YokohamaMunicipal',
    }),
  ]);

  const ymPoleByUri = new Map();
  for (const p of ymAllPoles) ymPoleByUri.set(p['owl:sameAs'], p);
  const ymCmPoleUris = new Set(ymCmPoles.map((p) => p['owl:sameAs']));

  const ymPatternIds = new Set();
  for (const p of ymCmPoles) {
    for (const pat of p['odpt:busroutePattern'] || []) {
      if (!EXCLUDE_REGEX.test(pat)) ymPatternIds.add(pat);
    }
  }
  console.log(`  Found ${ymPatternIds.size} Yokohama Municipal Bus patterns at Center Minami`);

  // Fetch YM BusroutePatterns in bulk by route number (only 7 calls instead of 85!)
  const ymRouteNums = new Set();
  for (const patUri of ymPatternIds) {
    const m = patUri.match(/YokohamaMunicipal\.(\d{3})/);
    if (m) ymRouteNums.add(m[1]);
  }
  const ymPatternByUri = new Map();
  for (const rNum of [...ymRouteNums].sort()) {
    const busrouteUri = `odpt.Busroute:YokohamaMunicipal.${rNum}`;
    const pats = await fetchOdpt('odpt:BusroutePattern', { 'odpt:busroute': busrouteUri });
    for (const p of pats) {
      if (ymPatternIds.has(p['owl:sameAs'])) {
        ymPatternByUri.set(p['owl:sameAs'], p);
      }
    }
  }
  console.log(`  Loaded ${ymPatternByUri.size}/${ymPatternIds.size} YM Bus patterns in ${ymRouteNums.size} bulk calls`);

  const ymPatternList = [...ymPatternIds];
  const ymPatternRecords = [];
  for (let idx = 0; idx < ymPatternList.length; idx++) {
    const patUri = ymPatternList[idx];
    if ((idx + 1) % 20 === 0 || idx === 0) {
      console.log(`  Fetching YM Bus timetables ${idx + 1}/${ymPatternList.length}...`);
    }
    let pat = ymPatternByUri.get(patUri);
    if (!pat) {
      const patArr = await fetchOdpt('odpt:BusroutePattern', { 'owl:sameAs': patUri });
      pat = patArr[0];
    }
    const ttArr = await fetchOdpt('odpt:BusTimetable', { 'odpt:busroutePattern': patUri });
    ymPatternRecords.push({ pat, timetables: ttArr });
  }

  // Group patterns by logical route code (e.g., 73, 80, 124, 302, 304, 306, 318)
  let ymTripsAdded = 0;
  for (const { pat, timetables } of ymPatternRecords) {
    if (!pat || !timetables?.length) continue;
    const rawTitle = toHalfWidth(pat['dc:title'] || '');
    if (EXCLUDE_REGEX.test(rawTitle)) continue;

    // Normalize route number: "073系統" -> "73", "080系統" -> "80", "302系統" -> "302"
    const codeMatch = rawTitle.match(/(\d+)/);
    const routeCode = codeMatch ? String(Number(codeMatch[1])) : rawTitle.replace(/系統$/, '');
    const routeId = `ybus-${routeCode}`;

    const poleOrder = (pat['odpt:busstopPoleOrder'] || [])
      .slice()
      .sort((a, b) => a['odpt:index'] - b['odpt:index']);
    if (poleOrder.length < 2) continue;

    // Extract stop coordinates & register stops
    const stopEntries = [];
    for (const po of poleOrder) {
      const pUri = po['odpt:busstopPole'];
      const pObj = ymPoleByUri.get(pUri);
      if (!pObj || pObj['geo:lat'] == null || pObj['geo:long'] == null) continue;
      const isCM = ymCmPoleUris.has(pUri) || /^センター南駅/.test(pObj['dc:title'] || '');
      const stopId = isCM ? 'center-minami' : `ym:${pObj['owl:sameAs'].split(':').pop()}`;
      const coord = [Number(pObj['geo:long']), Number(pObj['geo:lat'])];
      registerStop({
        id: stopId,
        nameJa: isCM ? 'センター南駅' : pObj['dc:title'],
        nameEn: isCM ? 'Center Minami' : pObj['dc:title'],
        code: isCM ? 'B29 / G04' : undefined,
        coord,
        isHub: isCM,
        category: 'bus-yokohama',
        routeId,
      });
      stopEntries.push({ poleUri: pUri, stopId, coord });
    }
    if (stopEntries.length < 2) continue;

    // Official GPS-exact road polyline from ug:region!
    let shapeCoords = null;
    if (pat['ug:region']?.type === 'LineString' && Array.isArray(pat['ug:region'].coordinates)) {
      shapeCoords = pat['ug:region'].coordinates;
    } else if (pat['ug:region']?.type === 'MultiLineString' && Array.isArray(pat['ug:region'].coordinates)) {
      shapeCoords = pat['ug:region'].coordinates.flat();
    }

    if (!shapeCoords || shapeCoords.length < 2) {
      const cacheKey = `ym-osrm-${pat['owl:sameAs']}`;
      if (osrmCache[cacheKey]?.length >= 2) {
        shapeCoords = osrmCache[cacheKey];
      } else {
        shapeCoords = await routeAlongRoadsOSRM(stopEntries.map((s) => s.coord));
        osrmCache[cacheKey] = shapeCoords;
      }
    }

    const shapeId = registerShape(
      `ym:${pat['owl:sameAs'].split(':').pop()}`,
      shapeCoords
    );

    if (!routesOut[routeId]) {
      routesOut[routeId] = {
        id: routeId,
        code: routeCode,
        nameJa: `横浜市営バス ${routeCode}系統`,
        nameEn: `Municipal Bus ${routeCode}`,
        operatorJa: '横浜市営バス',
        operatorEn: 'Yokohama Municipal Bus',
        category: 'bus-yokohama',
        shapeIds: [],
        coordinates: shapesOut[shapeId],
        headsignForwardJa: '',
        headsignForwardEn: '',
        headsignReverseJa: '',
        headsignReverseEn: '',
        bidirectional: true,
      };
    }
    if (!routesOut[routeId].shapeIds.includes(shapeId)) {
      routesOut[routeId].shapeIds.push(shapeId);
    }

    // Pre-project pattern stops monotonically onto this exact official shape
    const patternStopDists = projectStopsMonotonic(
      stopEntries.map((s) => s.coord),
      shapesOut[shapeId]
    );
    const distByIndex = new Map();
    const stopIdByPole = new Map();
    for (let i = 0; i < stopEntries.length; i++) {
      distByIndex.set(i, patternStopDists[i]);
      stopIdByPole.set(stopEntries[i].poleUri, {
        stopId: stopEntries[i].stopId,
        dist: patternStopDists[i],
      });
    }

    for (const tt of timetables) {
      const days = mapCalendarToDays(tt['odpt:calendar']);
      if (!days.length) continue;

      const objs = (tt['odpt:busTimetableObject'] || [])
        .slice()
        .sort((a, b) => a['odpt:index'] - b['odpt:index']);
      if (objs.length < 2) continue;

      const compactStops = [];
      let lastTime = 0;
      let lastDist = 0;
      let headsignJa = '';

      for (let i = 0; i < objs.length; i++) {
        const o = objs[i];
        if (!headsignJa && o['odpt:destinationSign']) {
          headsignJa = o['odpt:destinationSign'];
        }
        const pUri = o['odpt:busstopPole'];
        const mapped = stopIdByPole.get(pUri);
        const stopId =
          mapped?.stopId ??
          (ymCmPoleUris.has(pUri) ? 'center-minami' : null);
        if (!stopId) continue;

        const isMid = Boolean(o['odpt:isMidnight']);
        let arrSec = parseTimeSec(o['odpt:arrivalTime'] || o['odpt:departureTime'], isMid);
        let depSec = parseTimeSec(o['odpt:departureTime'] || o['odpt:arrivalTime'], isMid);
        if (arrSec === null || depSec === null) continue;
        if (arrSec < lastTime) arrSec = lastTime + 15;
        if (depSec <= arrSec) depSec = arrSec + 18; // Subtle boarding dwell
        lastTime = depSec;

        const rawDist =
          i < patternStopDists.length && stopEntries[i]?.poleUri === pUri
            ? patternStopDists[i]
            : mapped?.dist ?? lastDist;
        const dist = Math.max(lastDist, rawDist);
        lastDist = dist;

        compactStops.push([stopId, arrSec, depSec, dist]);
      }

      if (compactStops.length < 2) continue;

      const cleanHeadsign = headsignJa || `${routeCode}系統`;
      for (const day of days) {
        tripsOut[day].push({
          id: `${tt['owl:sameAs']}:${day}`,
          routeId,
          shapeId,
          dir: 0,
          headsignJa: cleanHeadsign,
          headsignEn: cleanHeadsign,
          stops: compactStops,
        });
        ymTripsAdded++;
      }
    }
  }
  console.log(`  ✓ Ingested ${ymTripsAdded} Yokohama Municipal Bus trip-day entries`);

  // =========================================================================
  // 3. TOKYU BUS (Local routes only, strictly excluding Kuukou airport buses)
  // =========================================================================
  console.log('\n[3/3] Fetching Tokyu Bus local routes, stops & timetables...');
  const [tkAllPoles, tkAllPatterns] = await Promise.all([
    fetchOdpt('odpt:BusstopPole', { 'odpt:operator': 'odpt.Operator:TokyuBus' }),
    fetchOdpt('odpt:BusroutePattern', { 'odpt:operator': 'odpt.Operator:TokyuBus' }),
  ]);

  const tkPoleByUri = new Map();
  const tkCmPoleUris = new Set();
  for (const p of tkAllPoles) {
    tkPoleByUri.set(p['owl:sameAs'], p);
    if (/センター南/.test(p['dc:title'] || '')) {
      tkCmPoleUris.add(p['owl:sameAs']);
    }
  }

  const tkLocalPatterns = tkAllPatterns.filter((pat) => {
    const uri = pat['owl:sameAs'] || '';
    const title = toHalfWidth(pat['dc:title'] || '');
    if (EXCLUDE_REGEX.test(uri) || EXCLUDE_REGEX.test(title)) return false;
    const order = pat['odpt:busstopPoleOrder'] || [];
    return order.some(
      (o) => tkCmPoleUris.has(o['odpt:busstopPole']) || /センター南/.test(o['odpt:note'] || '')
    );
  });

  console.log(`  Found ${tkLocalPatterns.length} local Tokyu Bus patterns (airport buses excluded)`);

  let tkTripsAdded = 0;
  for (const pat of tkLocalPatterns) {
    const routeCode = toHalfWidth(pat['dc:title'] || '');
    const routeId = `tokyu-${routeCode}`;
    const poleOrder = (pat['odpt:busstopPoleOrder'] || [])
      .slice()
      .sort((a, b) => a['odpt:index'] - b['odpt:index']);
    if (poleOrder.length < 2) continue;

    const stopEntries = [];
    for (const po of poleOrder) {
      const pUri = po['odpt:busstopPole'];
      const pObj = tkPoleByUri.get(pUri);
      if (!pObj || pObj['geo:lat'] == null || pObj['geo:long'] == null) continue;
      const isCM = tkCmPoleUris.has(pUri) || /^センター南/.test(pObj['dc:title'] || '');
      const stopId = isCM ? 'center-minami' : `tk:${pObj['owl:sameAs'].split(':').pop()}`;
      const coord = [Number(pObj['geo:long']), Number(pObj['geo:lat'])];
      registerStop({
        id: stopId,
        nameJa: isCM ? 'センター南駅' : pObj['dc:title'],
        nameEn: isCM ? 'Center Minami' : pObj['dc:title'],
        code: isCM ? 'B29 / G04' : undefined,
        coord,
        isHub: isCM,
        category: 'bus-tokyu',
        routeId,
      });
      stopEntries.push({ poleUri: pUri, stopId, nameJa: pObj['dc:title'], coord });
    }
    if (stopEntries.length < 2) continue;

    // Prefer exact surveyed OSM bus street graph for Tokyu Bus; fallback to zero-straight-cut OSRM (v3 cache)
    const osmGraphEntry = osmRealData.tokyuOsm?.[routeCode];
    let shapeCoords = null;
    if (osmGraphEntry?.waySegs?.length) {
      const graphRes = routeStopsOnOsmWayGraph(
        osmGraphEntry.waySegs,
        stopEntries.map((s) => s.coord)
      );
      if (graphRes?.coords?.length >= 2) {
        shapeCoords = graphRes.coords;
        console.log(
          `  [OSM street graph] ✓ Tokyu ${routeCode} (${pat['owl:sameAs'].split('.').pop()}): ${shapeCoords.length} pts (maxSnap=${graphRes.maxStopSnapErr}m)`
        );
      }
    }

    if (!shapeCoords || shapeCoords.length < 2) {
      const cacheKey = `tk-clean-v3-${pat['owl:sameAs']}`;
      shapeCoords = osrmCache[cacheKey];
      if (!shapeCoords || shapeCoords.length < 2) {
        console.log(`  [OSRM clean v3] Routing Tokyu ${routeCode} across ${stopEntries.length} real stops...`);
        shapeCoords = await routeBusStopsCleanly(stopEntries.map((s) => s.coord));
        osrmCache[cacheKey] = shapeCoords;
      }
    }

    const shapeId = registerShape(
      `tk:${pat['owl:sameAs'].split(':').pop()}`,
      osmGraphEntry?.waySegs?.length ? shapeCoords : stripHairpinSpikes(shapeCoords)
    );

    if (!routesOut[routeId]) {
      routesOut[routeId] = {
        id: routeId,
        code: routeCode,
        nameJa: `東急バス ${routeCode}系統`,
        nameEn: `Tokyu Bus ${routeCode}`,
        operatorJa: '東急バス',
        operatorEn: 'Tokyu Bus',
        category: 'bus-tokyu',
        shapeIds: [],
        coordinates: shapesOut[shapeId],
        headsignForwardJa: '',
        headsignForwardEn: '',
        headsignReverseJa: '',
        headsignReverseEn: '',
        bidirectional: true,
      };
    }
    if (!routesOut[routeId].shapeIds.includes(shapeId)) {
      routesOut[routeId].shapeIds.push(shapeId);
    }

    const patternStopDists = projectStopsMonotonic(
      stopEntries.map((s) => s.coord),
      shapesOut[shapeId]
    );
    const stopInfoByPole = new Map();
    for (let i = 0; i < stopEntries.length; i++) {
      stopInfoByPole.set(stopEntries[i].poleUri, {
        stopId: stopEntries[i].stopId,
        dist: patternStopDists[i],
      });
    }

    const terminalName = stopEntries[stopEntries.length - 1]?.nameJa || routeCode;
    const timetables = await fetchOdpt('odpt:BusTimetable', {
      'odpt:busroutePattern': pat['owl:sameAs'],
    });

    for (const tt of timetables) {
      const days = mapCalendarToDays(tt['odpt:calendar']);
      if (!days.length) continue;

      const objs = (tt['odpt:busTimetableObject'] || [])
        .slice()
        .sort((a, b) => a['odpt:index'] - b['odpt:index']);
      if (objs.length < 2) continue;

      const compactStops = [];
      let lastTime = 0;
      let lastDist = 0;
      let headsignJa = '';

      for (let i = 0; i < objs.length; i++) {
        const o = objs[i];
        if (!headsignJa && o['odpt:destinationSign']) {
          headsignJa = o['odpt:destinationSign'];
        }
        const pUri = o['odpt:busstopPole'];
        const mapped = stopInfoByPole.get(pUri);
        const stopId =
          mapped?.stopId ?? (tkCmPoleUris.has(pUri) ? 'center-minami' : null);
        if (!stopId) continue;

        let arrSec = parseTimeSec(o['odpt:arrivalTime'] || o['odpt:departureTime'], Boolean(o['odpt:isMidnight']));
        let depSec = parseTimeSec(o['odpt:departureTime'] || o['odpt:arrivalTime'], Boolean(o['odpt:isMidnight']));
        if (arrSec === null || depSec === null) continue;
        if (arrSec < lastTime) arrSec = lastTime + 15;
        if (depSec <= arrSec) depSec = arrSec + 18;
        lastTime = depSec;

        const rawDist =
          i < patternStopDists.length && stopEntries[i]?.poleUri === pUri
            ? patternStopDists[i]
            : mapped?.dist ?? lastDist;
        const dist = Math.max(lastDist, rawDist);
        lastDist = dist;

        compactStops.push([stopId, arrSec, depSec, dist]);
      }

      if (compactStops.length < 2) continue;

      const cleanHeadsign = headsignJa || `${terminalName} 行`;
      for (const day of days) {
        tripsOut[day].push({
          id: `${tt['owl:sameAs']}:${day}`,
          routeId,
          shapeId,
          dir: 0,
          headsignJa: cleanHeadsign,
          headsignEn: cleanHeadsign,
          stops: compactStops,
        });
        tkTripsAdded++;
      }
    }
  }
  console.log(`  ✓ Ingested ${tkTripsAdded} Tokyu Bus trip-day entries`);

  await saveGeometryCache(CACHE_PATH, osrmCache);

  const networkJson = {
    meta: {
      source: 'odpt-gtfs',
      sourceLabel:
        'Official ODPT v4 Timetables & Route Geometries (Yokohama Municipal Subway/Bus + Tokyu Bus)',
      generatedAt: new Date().toISOString(),
      blueLineCutoff: FULL_BLUE_LINE ? 'Full Line (B01–B32)' : 'Shin-Yokohama (B25)',
      excludedPatterns: ['Kuukou (空港連絡)', '羽田空港', '成田空港', '高速', 'リムジン'],
      operators: [
        '横浜市交通局 (Yokohama Municipal Subway & Bus)',
        '東急バス (Tokyu Bus)',
      ],
    },
    hubCoord: CENTER_MINAMI_COORD,
    bounds: [roundCoord([minLng, minLat]), roundCoord([maxLng, maxLat])],
    stops: stopsOut,
    shapes: shapesOut,
    routes: routesOut,
  };

  await fs.writeFile(
    path.join(OUT_DIR, 'network.json'),
    JSON.stringify(networkJson),
    'utf8'
  );

  for (const day of ['weekday', 'saturday', 'holiday']) {
    await fs.writeFile(
      path.join(OUT_DIR, `trips-${day}.json`),
      JSON.stringify({
        serviceDay: day,
        tripCount: tripsOut[day].length,
        trips: tripsOut[day],
      }),
      'utf8'
    );
  }

  console.log('\n================================================');
  console.log('✓ OFFICIAL ODPT DATA INGESTION COMPLETE');
  console.log(`  Routes:          ${Object.keys(routesOut).length} (${Object.values(routesOut).map((r) => r.code).join(', ')})`);
  console.log(`  Unique shapes:   ${Object.keys(shapesOut).length}`);
  console.log(`  Stops/Stations:  ${Object.keys(stopsOut).length}`);
  console.log(`  Weekday trips:   ${tripsOut.weekday.length}`);
  console.log(`  Saturday trips:  ${tripsOut.saturday.length}`);
  console.log(`  Holiday trips:   ${tripsOut.holiday.length}`);
  console.log(`  Bounds:          ${JSON.stringify(networkJson.bounds)}`);
  console.log('================================================\n');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
