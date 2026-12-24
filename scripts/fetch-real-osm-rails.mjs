import fs from 'node:fs/promises';
import path from 'node:path';
import {
  haversineMeters,
  roundCoord,
  simplifyPolyline,
} from './lib/osmGeometry.mjs';

const OSM_API = 'https://api.openstreetmap.org/api/0.6';

async function fetchOsmRelationFull(relId) {
  const url = `${OSM_API}/relation/${relId}/full.json`;
  console.log(`[OSM API] Fetching relation/${relId}/full.json...`);
  const res = await fetch(url, {
    headers: { 'User-Agent': 'CenterMinamiTransportation/1.0' },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`OSM relation ${relId} HTTP ${res.status}`);
  return res.json();
}

/**
 * Reconstruct the exact ordered polyline from an OSM /relation/:id/full.json payload.
 * Uses the exact member way order from the relation!
 */
function buildPolylineFromFullRelation(data, relId) {
  const nodes = new Map();
  const ways = new Map();
  let rel = null;

  for (const el of data.elements || []) {
    if (el.type === 'node') nodes.set(el.id, [el.lon, el.lat]);
    else if (el.type === 'way') ways.set(el.id, el);
    else if (el.type === 'relation' && el.id === relId) rel = el;
  }
  if (!rel) throw new Error(`Relation ${relId} not found in payload`);

  // Extract ordered track/road way members (excluding platforms/stop areas)
  const waySegs = [];
  for (const m of rel.members || []) {
    if (m.type !== 'way') continue;
    if (m.role === 'platform' || m.role === 'platform_exit_only' || m.role === 'platform_entry_only') {
      continue;
    }
    const w = ways.get(m.ref);
    if (!w || !Array.isArray(w.nodes) || w.nodes.length < 2) continue;
    // Skip station buildings/areas/footways
    if (w.tags?.building || w.tags?.railway === 'platform' || w.tags?.public_transport === 'platform') {
      continue;
    }
    const coords = w.nodes.map((nid) => nodes.get(nid)).filter(Boolean);
    if (coords.length >= 2) {
      // Enforce oneway strictly on bus rotaries / service loops / roundabouts so buses
      // loop cleanly around Center Kita & Center Minami rotaries, while keeping divided
      // arterial roads bidirectional for single-relation OSM bus routes.
      const isRotaryOrService =
        w.tags?.highway === 'service' ||
        w.tags?.highway === 'unclassified' ||
        w.tags?.junction === 'roundabout';
      const oneway =
        isRotaryOrService &&
        (w.tags?.oneway === 'yes' ||
          w.tags?.oneway === '1' ||
          w.tags?.junction === 'roundabout');
      const onewayRev = isRotaryOrService && w.tags?.oneway === '-1';
      waySegs.push({
        role: m.role || '',
        oneway: oneway ? 1 : onewayRev ? -1 : 0,
        coords,
      });
    }
  }

  return { rel, waySegs };
}

/** Stitch an ordered list of way segments into a single continuous polyline */
function stitchOrderedWays(waySegs, startCoord, endCoord) {
  if (!waySegs.length) return [];
  const segs = waySegs.map((w) => w.coords);

  // Stitch sequentially respecting shared endpoints (and falling back to nearest-next if unordered)
  const chains = [];
  let cur = null;

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    if (!cur) {
      if (i + 1 < segs.length) {
        const next = segs[i + 1];
        const dEnd = Math.min(
          haversineMeters(seg[seg.length - 1], next[0]),
          haversineMeters(seg[seg.length - 1], next[next.length - 1])
        );
        const dStart = Math.min(
          haversineMeters(seg[0], next[0]),
          haversineMeters(seg[0], next[next.length - 1])
        );
        cur = dStart < dEnd ? [...seg].reverse() : [...seg];
      } else {
        cur = [...seg];
      }
      continue;
    }

    const tail = cur[cur.length - 1];
    const d0 = haversineMeters(tail, seg[0]);
    const d1 = haversineMeters(tail, seg[seg.length - 1]);
    const gap = Math.min(d0, d1);
    if (gap <= 120) {
      const oriented = d1 < d0 ? [...seg].reverse() : seg;
      for (let k = 1; k < oriented.length; k++) cur.push(oriented[k]);
    } else {
      // Check if it attaches to the head of cur
      const head = cur[0];
      const h0 = haversineMeters(head, seg[0]);
      const h1 = haversineMeters(head, seg[seg.length - 1]);
      if (Math.min(h0, h1) <= 120) {
        const oriented = h1 < h0 ? seg : [...seg].reverse();
        cur = [...oriented.slice(0, -1), ...cur];
      } else {
        chains.push(cur);
        cur = [...seg];
      }
    }
  }
  if (cur) chains.push(cur);

  // Merge chains greedily if any broke due to minor way ordering
  let merged = chains.sort((a, b) => b.length - a.length)[0];
  const remaining = chains.slice(1);
  let progressed = true;
  while (progressed && remaining.length > 0) {
    progressed = false;
    for (let i = 0; i < remaining.length; i++) {
      const ch = remaining[i];
      const tail = merged[merged.length - 1];
      const head = merged[0];
      const t0 = haversineMeters(tail, ch[0]);
      const t1 = haversineMeters(tail, ch[ch.length - 1]);
      const h0 = haversineMeters(head, ch[0]);
      const h1 = haversineMeters(head, ch[ch.length - 1]);
      const best = Math.min(t0, t1, h0, h1);
      if (best <= 250) {
        if (best === t0) merged = [...merged, ...ch.slice(1)];
        else if (best === t1) merged = [...merged, ...[...ch].reverse().slice(1)];
        else if (best === h1) merged = [...ch.slice(0, -1), ...merged];
        else merged = [...[...ch].reverse().slice(0, -1), ...merged];
        remaining.splice(i, 1);
        progressed = true;
        break;
      }
    }
  }

  // Trim between startCoord and endCoord
  let sIdx = 0;
  let eIdx = merged.length - 1;
  let sBest = Infinity;
  let eBest = Infinity;
  for (let i = 0; i < merged.length; i++) {
    const ds = haversineMeters(merged[i], startCoord);
    const de = haversineMeters(merged[i], endCoord);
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
      ? merged.slice(sIdx, eIdx + 1)
      : merged.slice(eIdx, sIdx + 1).reverse();

  return sliced;
}

function minDistToPolyline(pt, coords) {
  let best = Infinity;
  for (const c of coords) {
    const d = haversineMeters(pt, c);
    if (d < best) best = d;
  }
  return Math.round(best);
}

async function main() {
  const SHINYOKOHAMA = [139.61732, 35.50888];
  const AZAMINO = [139.55388, 35.56802];
  const NAKAYAMA = [139.54044, 35.51514];
  const HIYOSHI = [139.64745, 35.55321];

  const rails = {};

  // 1. Blue Line: relations 1905261 & 7732276
  for (const [key, relId, startC, endC] of [
    ['subway-blue:fwd', 1905261, SHINYOKOHAMA, AZAMINO],
    ['subway-blue:rev', 7732276, AZAMINO, SHINYOKOHAMA],
    ['subway-green:fwd', 3444217, NAKAYAMA, HIYOSHI],
    ['subway-green:rev', 7732275, HIYOSHI, NAKAYAMA],
  ]) {
    const data = await fetchOsmRelationFull(relId);
    const { rel, waySegs } = buildPolylineFromFullRelation(data, relId);
    const stitched = stitchOrderedWays(waySegs, startC, endC);
    const clean = simplifyPolyline(stitched, 0.000015);
    rails[key] = clean;
    console.log(
      `  ✓ ${key} (rel ${relId}: ${rel.tags?.name || ''}) -> ${clean.length} pts (startErr=${minDistToPolyline(startC, clean)}m, endErr=${minDistToPolyline(endC, clean)}m)`
    );
  }

  // Verify exact station alignment for key stations user called out!
  const checkStations = [
    ['Nakagawa B31', [139.5703, 35.56266], 'subway-blue:fwd'],
    ['Nippa B27', [139.61238, 35.52708], 'subway-blue:fwd'],
    ['Center Minami B29', [139.57471, 35.54563], 'subway-blue:fwd'],
    ['Center Kita B30', [139.57905, 35.55338], 'subway-blue:fwd'],
    ['Kita-Yamata G06', [139.59283, 35.56095], 'subway-green:fwd'],
    ['Center Minami G04', [139.57471, 35.54563], 'subway-green:fwd'],
    ['Center Kita G05', [139.57905, 35.55338], 'subway-green:fwd'],
  ];
  console.log('\nStation-to-track accuracy audit:');
  for (const [name, coord, key] of checkStations) {
    console.log(`  ${name}: ${minDistToPolyline(coord, rails[key])}m from real OSM track`);
  }

  // 2. Also inspect Tokyu Bus OSM relations (3355651 南31, 3377692 鷺04, 4085978 綱45, 4451091 南61)
  const tokyuOsm = {};
  for (const [code, relId] of [
    ['南31', 3355651],
    ['鷺04', 3377692],
    ['綱45', 4085978],
    ['南61', 4451091],
  ]) {
    const data = await fetchOsmRelationFull(relId);
    const { rel, waySegs } = buildPolylineFromFullRelation(data, relId);
    // Check if relation splits ways by forward/backward roles or is a single chain
    const roles = {};
    for (const w of waySegs) roles[w.role || 'both'] = (roles[w.role || 'both'] || 0) + 1;
    console.log(`  Tokyu ${code} (rel ${relId}): totalWays=${waySegs.length}, roles=`, roles);
    tokyuOsm[code] = {
      relId,
      name: rel.tags?.name || code,
      waySegs: waySegs.map((w) => ({
        role: w.role,
        oneway: w.oneway,
        coords: w.coords.map((c) => roundCoord(c)),
      })),
    };
  }

  const outPath = path.join(process.cwd(), 'data', 'cache', 'osm-real-rails.json');
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, JSON.stringify({ rails, tokyuOsm }), 'utf8');
  console.log(`\n✓ Saved exact surveyed OSM tracks to ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
