/**
 * Official ODPT GTFS-JP Ingestion Pipeline for Center Minami Station
 *
 * Usage:
 *   1. Drop downloaded ODPT GTFS-JP .zip archives into ./data/raw/
 *      (e.g. YokohamaMunicipal-Subway.zip, YokohamaMunicipal-Bus.zip, TokyuBus.zip)
 *   2. Run: npm run ingest-gtfs
 *
 * Options:
 *   --full-blue-line   Do not trim Subway Blue Line at Shin-Yokohama (B25)
 *   --no-osrm          Skip OSRM road-snapping fallback for routes lacking shapes.txt
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { parse } from 'csv-parse/sync';
import {
  haversineMeters,
  loadGeometryCache,
  roundCoord,
  routeAlongRoadsOSRM,
  saveGeometryCache,
  simplifyPolyline,
  trimPolyline,
} from './lib/osmGeometry.mjs';

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, 'data', 'raw');
const CACHE_PATH = path.join(ROOT, 'data', 'cache', 'osm-geometries.json');
const OUT_DIR = path.join(ROOT, 'public', 'data');

const CENTER_MINAMI_COORD = [139.5735, 35.545];
const SHINYOKOHAMA_COORD = [139.6176, 35.5074];

const EXCLUDE_REGEX =
  /羽田空港|成田空港|空港連絡|リムジン|高速バス|高速|深夜急行|Haneda|Narita|Airport|Limousine|Expressway/i;
const EXCLUDE_ROUTE_TYPES = new Set(['200', '201', '202', '204', '702']);

const FULL_BLUE_LINE = process.argv.includes('--full-blue-line');
const SKIP_OSRM = process.argv.includes('--no-osrm');

function parseGtfsTimeSec(raw) {
  if (!raw) return null;
  const parts = raw.trim().split(':').map(Number);
  if (parts.length < 2 || parts.some(Number.isNaN)) return null;
  return parts[0] * 3600 + parts[1] * 60 + (parts[2] || 0);
}

async function readCsvFromZip(zip, filename) {
  const entry =
    zip.file(filename) ||
    Object.values(zip.files).find((f) => f.name.endsWith('/' + filename));
  if (!entry) return [];
  const text = (await entry.async('string')).replace(/^\uFEFF/, '');
  if (!text.trim()) return [];
  return parse(text, {
    columns: true,
    skip_empty_lines: true,
    relax_column_count: true,
    trim: true,
  });
}

function classifyServiceDays(calendarRows, calendarDateRows) {
  // Returns Map<service_id, Set<'weekday'|'saturday'|'holiday'>>
  const map = new Map();
  const add = (sid, day) => {
    if (!map.has(sid)) map.set(sid, new Set());
    map.get(sid).add(day);
  };

  for (const row of calendarRows) {
    const sid = row.service_id;
    if (!sid) continue;
    const isWeekday =
      row.monday === '1' ||
      row.tuesday === '1' ||
      row.wednesday === '1' ||
      row.thursday === '1' ||
      row.friday === '1';
    const isSat = row.saturday === '1';
    const isSun = row.sunday === '1';

    if (isWeekday) add(sid, 'weekday');
    if (isSat) add(sid, 'saturday');
    if (isSun) add(sid, 'holiday');
  }

  // Fallback heuristics for GTFS-JP feeds that only define calendar_dates.txt or Japanese service_ids
  const allSids = new Set([
    ...calendarRows.map((r) => r.service_id),
    ...calendarDateRows.map((r) => r.service_id),
  ]);

  for (const sid of allSids) {
    if (!sid || (map.has(sid) && map.get(sid).size > 0)) continue;
    if (/平日|weekday|heijitsu/i.test(sid)) add(sid, 'weekday');
    if (/土休|土日|sat.*hol|weekend/i.test(sid)) {
      add(sid, 'saturday');
      add(sid, 'holiday');
    } else {
      if (/土曜|sat/i.test(sid)) add(sid, 'saturday');
      if (/日曜|休日|祝|sun|hol/i.test(sid)) add(sid, 'holiday');
    }
  }

  // If still unclassified, inspect actual dates in calendar_dates.txt (exception_type === '1')
  for (const row of calendarDateRows) {
    if (row.exception_type !== '1' || !row.service_id || !row.date) continue;
    if (map.has(row.service_id) && map.get(row.service_id).size > 0) continue;
    const y = Number(row.date.slice(0, 4));
    const m = Number(row.date.slice(4, 6)) - 1;
    const d = Number(row.date.slice(6, 8));
    const dow = new Date(Date.UTC(y, m, d)).getUTCDay();
    if (dow === 0) add(row.service_id, 'holiday');
    else if (dow === 6) add(row.service_id, 'saturday');
    else add(row.service_id, 'weekday');
  }

  return map;
}

function classifyCategory(agencyName, route, zipName) {
  const combined = `${agencyName} ${route.route_short_name || ''} ${route.route_long_name || ''} ${zipName}`;
  const isSubway =
    route.route_type === '1' ||
    /地下鉄|ブルーライン|グリーンライン|Blue Line|Green Line/i.test(combined);

  if (isSubway) {
    if (/グリーン|Green|4号線/i.test(combined)) return 'subway-green';
    return 'subway-blue';
  }
  if (/東急|Tokyu/i.test(combined)) return 'bus-tokyu';
  return 'bus-yokohama';
}

function isCenterMinamiStop(stop) {
  const name = stop.stop_name || '';
  if (/センター南|Center\s*Minami/i.test(name)) return true;
  const lat = Number(stop.stop_lat);
  const lng = Number(stop.stop_lon);
  if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
    return haversineMeters([lng, lat], CENTER_MINAMI_COORD) < 220;
  }
  return false;
}

function isShinYokohamaStop(stop) {
  const name = stop.stop_name || '';
  if (/新横浜|Shin-?Yokohama/i.test(name) && !/北新横浜|Kita-?Shin/i.test(name)) {
    return true;
  }
  const lat = Number(stop.stop_lat);
  const lng = Number(stop.stop_lon);
  if (!Number.isNaN(lat) && !Number.isNaN(lng)) {
    return haversineMeters([lng, lat], SHINYOKOHAMA_COORD) < 350;
  }
  return false;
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

function projectOntoPolyline(pt, coords, cum) {
  let bestSq = Infinity;
  let bestAlong = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    const [ax, ay] = coords[i];
    const [bx, by] = coords[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq > 0 ? Math.max(0, Math.min(1, ((pt[0] - ax) * dx + (pt[1] - ay) * dy) / lenSq)) : 0;
    const px = ax + t * dx;
    const py = ay + t * dy;
    const dSq = (pt[0] - px) ** 2 + (pt[1] - py) ** 2;
    if (dSq < bestSq) {
      bestSq = dSq;
      bestAlong = cum[i] + t * (cum[i + 1] - cum[i]);
    }
  }
  return bestAlong;
}

async function main() {
  await fs.mkdir(RAW_DIR, { recursive: true });
  const files = (await fs.readdir(RAW_DIR)).filter((f) => f.toLowerCase().endsWith('.zip'));

  if (files.length === 0) {
    console.error('\nNo GTFS-JP .zip files found in ./data/raw/');
    console.error('Once your ODPT account is approved:');
    console.error('  - Option A: Put ODPT_API_KEY=... in .env and run: npm run sync-odpt');
    console.error('  - Option B: Download Yokohama Municipal Subway, Yokohama Municipal Bus,');
    console.error('              and Tokyu Bus GTFS-JP ZIPs into ./data/raw/ and re-run:');
    console.error('              npm run ingest-gtfs\n');
    process.exit(1);
  }

  const cache = await loadGeometryCache(CACHE_PATH);
  const stopsOut = {};
  const routesOut = {};
  const tripsOut = { weekday: [], saturday: [], holiday: [] };
  const operatorsSet = new Set();

  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  for (const zipFile of files) {
    const zipPath = path.join(RAW_DIR, zipFile);
    console.log(`\nProcessing ${zipFile}...`);
    const buf = await fs.readFile(zipPath);
    const zip = await JSZip.loadAsync(buf);

    const [agencies, routes, stops, trips, stopTimes, calendar, calendarDates, shapes] =
      await Promise.all([
        readCsvFromZip(zip, 'agency.txt'),
        readCsvFromZip(zip, 'routes.txt'),
        readCsvFromZip(zip, 'stops.txt'),
        readCsvFromZip(zip, 'trips.txt'),
        readCsvFromZip(zip, 'stop_times.txt'),
        readCsvFromZip(zip, 'calendar.txt'),
        readCsvFromZip(zip, 'calendar_dates.txt'),
        readCsvFromZip(zip, 'shapes.txt'),
      ]);

    const prefix = path.basename(zipFile, '.zip').replace(/[^a-zA-Z0-9_-]/g, '_');
    const agencyName = agencies[0]?.agency_name || prefix;
    operatorsSet.add(agencyName);

    const stopById = new Map();
    const cmStopIds = new Set();
    for (const s of stops) {
      stopById.set(s.stop_id, s);
      if (isCenterMinamiStop(s)) cmStopIds.add(s.stop_id);
    }

    if (cmStopIds.size === 0) {
      console.log(`  Skipping ${zipFile}: no Center Minami stops found.`);
      continue;
    }

    // Group stop_times by trip_id and detect trips directly serving Center Minami
    const stByTrip = new Map();
    const cmTripIds = new Set();
    for (const st of stopTimes) {
      if (!stByTrip.has(st.trip_id)) stByTrip.set(st.trip_id, []);
      stByTrip.get(st.trip_id).push(st);
      if (cmStopIds.has(st.stop_id)) cmTripIds.add(st.trip_id);
    }

    const routeById = new Map(routes.map((r) => [r.route_id, r]));
    const serviceDayMap = classifyServiceDays(calendar, calendarDates);

    // Index shapes.txt
    const shapesById = new Map();
    for (const sh of shapes) {
      if (!shapesById.has(sh.shape_id)) shapesById.set(sh.shape_id, []);
      shapesById.get(sh.shape_id).push({
        seq: Number(sh.shape_pt_sequence),
        coord: [Number(sh.shape_pt_lon), Number(sh.shape_pt_lat)],
      });
    }
    for (const [, pts] of shapesById) {
      pts.sort((a, b) => a.seq - b.seq);
    }

    // Filter matching trips & group by canonical route
    const keptTrips = [];
    for (const trip of trips) {
      if (!cmTripIds.has(trip.trip_id)) continue;
      const route = routeById.get(trip.route_id);
      if (!route) continue;

      // Exclude highway & airport limousine buses strictly
      const labelBlob = `${route.route_short_name || ''} ${route.route_long_name || ''} ${trip.trip_headsign || ''}`;
      if (EXCLUDE_ROUTE_TYPES.has(String(route.route_type)) || EXCLUDE_REGEX.test(labelBlob)) {
        continue;
      }

      const days = serviceDayMap.get(trip.service_id);
      if (!days || days.size === 0) continue;

      const seqStops = (stByTrip.get(trip.trip_id) || [])
        .slice()
        .sort((a, b) => Number(a.stop_sequence) - Number(b.stop_sequence));
      if (seqStops.length < 2) continue;

      const category = classifyCategory(agencyName, route, zipFile);

      // Trim Blue Line trips cleanly at Shin-Yokohama (B25) unless --full-blue-line
      let trimmedStops = seqStops;
      if (category === 'subway-blue' && !FULL_BLUE_LINE) {
        const cmIdx = seqStops.findIndex((st) => cmStopIds.has(st.stop_id));
        const syIdx = seqStops.findIndex((st) => {
          const sObj = stopById.get(st.stop_id);
          return sObj && isShinYokohamaStop(sObj);
        });
        if (cmIdx !== -1 && syIdx !== -1) {
          if (syIdx > cmIdx) {
            trimmedStops = seqStops.slice(0, syIdx + 1);
          } else {
            trimmedStops = seqStops.slice(syIdx);
          }
        }
      }

      if (trimmedStops.length < 2) continue;
      keptTrips.push({ trip, route, category, days, seqStops: trimmedStops });
    }

    console.log(`  Found ${keptTrips.length} qualifying trips serving Center Minami.`);

    // Build representative route geometries (grouped by route_id + shape_id or direction)
    const routeGeomGroups = new Map();
    for (const item of keptTrips) {
      const rKey = `${prefix}:${item.route.route_id}`;
      if (!routeGeomGroups.has(rKey)) {
        routeGeomGroups.set(rKey, {
          routeKey: rKey,
          route: item.route,
          category: item.category,
          bestShapeId: item.trip.shape_id || null,
          longestStops: item.seqStops,
          trips: [],
        });
      }
      const grp = routeGeomGroups.get(rKey);
      grp.trips.push(item);
      if (item.seqStops.length > grp.longestStops.length) {
        grp.longestStops = item.seqStops;
        if (item.trip.shape_id) grp.bestShapeId = item.trip.shape_id;
      }
    }

    for (const grp of routeGeomGroups.values()) {
      const repCoords = grp.longestStops
        .map((st) => stopById.get(st.stop_id))
        .filter(Boolean)
        .map((s) => [Number(s.stop_lon), Number(s.stop_lat)]);

      let geometry;
      if (grp.bestShapeId && shapesById.has(grp.bestShapeId)) {
        let shapeCoords = shapesById.get(grp.bestShapeId).map((p) => p.coord);
        if (grp.category === 'subway-blue' && !FULL_BLUE_LINE && repCoords.length >= 2) {
          shapeCoords = trimPolyline(shapeCoords, repCoords[0], repCoords[repCoords.length - 1]);
        }
        geometry = simplifyPolyline(shapeCoords, 0.000035);
      } else if (!SKIP_OSRM && grp.category.startsWith('bus-')) {
        const cKey = `gtfs-osrm-${grp.routeKey}`;
        if (cache[cKey]?.length >= 2) {
          geometry = cache[cKey];
        } else {
          geometry = await routeAlongRoadsOSRM(repCoords);
          cache[cKey] = geometry;
          await new Promise((r) => setTimeout(r, 200));
        }
      } else {
        geometry = repCoords.map((c) => roundCoord(c));
      }

      if (geometry.length < 2) continue;

      for (const [lng, lat] of geometry) {
        if (lng < minLng) minLng = lng;
        if (lat < minLat) minLat = lat;
        if (lng > maxLng) maxLng = lng;
        if (lat > maxLat) maxLat = lat;
      }

      const code =
        grp.route.route_short_name ||
        (grp.category === 'subway-blue'
          ? 'B'
          : grp.category === 'subway-green'
          ? 'G'
          : grp.route.route_id);

      routesOut[grp.routeKey] = {
        id: grp.routeKey,
        code,
        nameJa: grp.route.route_long_name || grp.route.route_short_name || code,
        nameEn: grp.route.route_long_name || code,
        operatorJa: agencyName,
        operatorEn: agencyName,
        category: grp.category,
        coordinates: geometry,
        stops: [],
        headsignForwardJa: grp.trips[0]?.trip.trip_headsign || '',
        headsignForwardEn: grp.trips[0]?.trip.trip_headsign || '',
        headsignReverseJa: '',
        headsignReverseEn: '',
        bidirectional: true,
      };

      const { cum } = computeCumDist(geometry);

      for (const item of grp.trips) {
        const compactStops = [];
        for (const st of item.seqStops) {
          const sObj = stopById.get(st.stop_id);
          if (!sObj) continue;
          const isHub = cmStopIds.has(st.stop_id);
          const normStopId = isHub ? 'center-minami' : `${prefix}:${st.stop_id}`;
          const coord = isHub
            ? CENTER_MINAMI_COORD
            : roundCoord([Number(sObj.stop_lon), Number(sObj.stop_lat)]);

          if (!stopsOut[normStopId]) {
            stopsOut[normStopId] = {
              id: normStopId,
              nameJa: isHub ? 'センター南駅' : sObj.stop_name,
              nameEn: isHub ? 'Center Minami' : sObj.stop_name,
              code: isHub ? 'B29 / G04' : sObj.stop_code || undefined,
              coord,
              isHub,
              categories: [],
              routeIds: [],
            };
          }
          if (!stopsOut[normStopId].categories.includes(grp.category)) {
            stopsOut[normStopId].categories.push(grp.category);
          }
          if (!stopsOut[normStopId].routeIds.includes(grp.routeKey)) {
            stopsOut[normStopId].routeIds.push(grp.routeKey);
          }

          const arr = parseGtfsTimeSec(st.arrival_time) ?? parseGtfsTimeSec(st.departure_time);
          const depRaw = parseGtfsTimeSec(st.departure_time) ?? arr;
          if (arr === null || depRaw === null) continue;
          const dep = depRaw <= arr ? arr + 20 : depRaw; // Ensure subtle visible dwell
          const distM = Math.round(projectOntoPolyline(coord, geometry, cum));
          compactStops.push([normStopId, arr, dep, distM]);
        }

        if (compactStops.length < 2) continue;

        const dir =
          compactStops[compactStops.length - 1][3] >= compactStops[0][3] ? 0 : 1;

        for (const day of item.days) {
          tripsOut[day].push({
            id: `${prefix}:${item.trip.trip_id}:${day}`,
            routeId: grp.routeKey,
            dir,
            headsignJa: item.trip.trip_headsign || routesOut[grp.routeKey].nameJa,
            headsignEn: item.trip.trip_headsign || routesOut[grp.routeKey].nameEn,
            stops: compactStops,
          });
        }
      }
    }
  }

  await saveGeometryCache(CACHE_PATH, cache);
  await fs.mkdir(OUT_DIR, { recursive: true });

  const networkJson = {
    meta: {
      source: 'odpt-gtfs',
      sourceLabel: 'ODPT Official GTFS-JP Timetable & Route Data',
      generatedAt: new Date().toISOString(),
      blueLineCutoff: FULL_BLUE_LINE ? 'Full Line (B01–B32)' : 'Shin-Yokohama (B25)',
      excludedPatterns: ['羽田空港', '成田空港', '空港連絡', '高速', 'リムジン'],
      operators: [...operatorsSet],
    },
    hubCoord: CENTER_MINAMI_COORD,
    bounds: [
      roundCoord([minLng, minLat]),
      roundCoord([maxLng, maxLat]),
    ],
    stops: stopsOut,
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

  console.log('\n✓ ODPT GTFS-JP ingestion complete!');
  console.log(`  - Routes: ${Object.keys(routesOut).length}`);
  console.log(`  - Stops:  ${Object.keys(stopsOut).length}`);
  console.log(`  - Weekday trips:  ${tripsOut.weekday.length}`);
  console.log(`  - Saturday trips: ${tripsOut.saturday.length}`);
  console.log(`  - Holiday trips:  ${tripsOut.holiday.length}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
