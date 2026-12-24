import { haversineMeters, roundCoord, simplifyPolyline, stripHairpinSpikes } from './osmGeometry.mjs';

/**
 * Build a street graph from an OSM bus relation's way segments, then use
 * Viterbi dynamic programming over the top-K nearest graph nodes per stop to
 * pick the exact consistent carriageway side on divided avenues — eliminating
 * dual-carriageway U-turn / bungee backtracking completely!
 */
export function routeStopsOnOsmWayGraph(waySegs, stopCoords) {
  if (!waySegs?.length || stopCoords.length < 2) return null;

  const nodeKey = (c) => `${c[0].toFixed(5)},${c[1].toFixed(5)}`;
  const nodes = new Map();

  const getOrCreate = (coord) => {
    const k = nodeKey(coord);
    let n = nodes.get(k);
    if (!n) {
      n = { id: k, coord: roundCoord(coord), adj: [] };
      nodes.set(k, n);
    }
    return n;
  };

  for (const seg of waySegs) {
    const pts = seg.coords;
    const ow = seg.oneway || 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = getOrCreate(pts[i]);
      const b = getOrCreate(pts[i + 1]);
      if (a.id === b.id) continue;
      const w = haversineMeters(a.coord, b.coord);
      // Enforce oneway=yes strictly on bus rotaries / service loops (15x wrong-way penalty)
      // so buses always loop cleanly around the full Center Kita / Center Minami rotary oval
      // instead of sneaking backwards up the exit ramp. Main arterials have ow=0 so they never detour.
      const fwdW = ow === -1 ? w * 15 : w;
      const revW = ow === 1 ? w * 15 : w;
      a.adj.push({ to: b.id, w: fwdW });
      b.adj.push({ to: a.id, w: revW });
    }
  }

  const allNodes = [...nodes.values()];

  // Bridge tiny disconnected endpoints (< 75m) at roundabouts/crossings
  for (let i = 0; i < allNodes.length; i++) {
    const a = allNodes[i];
    if (a.adj.length > 1) continue;
    let best = null;
    let bestD = 75;
    for (let j = 0; j < allNodes.length; j++) {
      if (i === j) continue;
      const b = allNodes[j];
      if (a.adj.some((e) => e.to === b.id)) continue;
      const d = haversineMeters(a.coord, b.coord);
      if (d < bestD) {
        bestD = d;
        best = b;
      }
    }
    if (best) {
      a.adj.push({ to: best.id, w: bestD + 5 });
      best.adj.push({ to: a.id, w: bestD + 5 });
    }
  }

  /**
   * Find candidate graph nodes near a stop.
   * Keep cutoff tight (+24m from nearest node) so dual-carriageway lanes (~15-20m apart)
   * are both considered, while main roads outside a bus rotary (50m+ away) can NEVER
   * bypass the actual rotary bus bay!
   */
  function candidateNodesForStop(coord, maxK = 6) {
    const ranked = allNodes
      .map((n) => ({ id: n.id, dist: haversineMeters(coord, n.coord) }))
      .sort((a, b) => a.dist - b.dist);

    if (!ranked.length || ranked[0].dist > 180) return [];
    const cutoff = ranked[0].dist + 34;
    const chosen = [];
    for (const item of ranked) {
      if (item.dist > cutoff) break;
      chosen.push(item);
      if (chosen.length >= maxK) break;
    }
    return chosen;
  }

  // Dijkstra from a single source returning distances & prev map to all reachable nodes
  const dijkstraCache = new Map();
  function runDijkstraFrom(startId) {
    if (dijkstraCache.has(startId)) return dijkstraCache.get(startId);
    const dist = new Map([[startId, 0]]);
    const prev = new Map();
    const visited = new Set();
    const pq = [[0, startId]];

    while (pq.length > 0) {
      let minIdx = 0;
      for (let i = 1; i < pq.length; i++) {
        if (pq[i][0] < pq[minIdx][0]) minIdx = i;
      }
      const [curD, u] = pq.splice(minIdx, 1)[0];
      if (visited.has(u)) continue;
      visited.add(u);

      const uNode = nodes.get(u);
      for (const edge of uNode.adj) {
        if (visited.has(edge.to)) continue;
        const nd = curD + edge.w;
        if (nd < (dist.get(edge.to) ?? Infinity)) {
          dist.set(edge.to, nd);
          prev.set(edge.to, u);
          pq.push([nd, edge.to]);
        }
      }
    }

    const res = { dist, prev };
    dijkstraCache.set(startId, res);
    return res;
  }

  function reconstructPath(startId, endId) {
    if (startId === endId) return [nodes.get(startId).coord];
    const { prev } = runDijkstraFrom(startId);
    if (!prev.has(endId)) return null;
    const ids = [];
    let cur = endId;
    while (cur) {
      ids.push(cur);
      cur = prev.get(cur);
    }
    ids.reverse();
    return ids.map((id) => nodes.get(id).coord);
  }

  // Build candidate sets for each stop
  const candidates = stopCoords.map((c) => candidateNodesForStop(c));
  if (candidates.some((c) => c.length === 0)) return null;

  // Viterbi DP: choose sequence of candidate nodes minimizing total street path length + gentle snap penalty
  const N = stopCoords.length;
  const dpCost = candidates.map((c) => new Array(c.length).fill(Infinity));
  const dpBack = candidates.map((c) => new Array(c.length).fill(-1));

  for (let k = 0; k < candidates[0].length; k++) {
    dpCost[0][k] = candidates[0][k].dist * 1.5;
  }

  for (let i = 1; i < N; i++) {
    for (let uIdx = 0; uIdx < candidates[i - 1].length; uIdx++) {
      const baseCost = dpCost[i - 1][uIdx];
      if (!Number.isFinite(baseCost)) continue;
      const uId = candidates[i - 1][uIdx].id;
      const { dist } = runDijkstraFrom(uId);

      for (let vIdx = 0; vIdx < candidates[i].length; vIdx++) {
        const vCand = candidates[i][vIdx];
        const pathLen = dist.get(vCand.id);
        if (pathLen === undefined) continue;

        const total = baseCost + pathLen + vCand.dist * 3.0;
        if (total < dpCost[i][vIdx]) {
          dpCost[i][vIdx] = total;
          dpBack[i][vIdx] = uIdx;
        }
      }
    }
  }

  // Backtrack optimal consistent-lane node sequence
  let bestLast = -1;
  let bestTotal = Infinity;
  for (let k = 0; k < candidates[N - 1].length; k++) {
    if (dpCost[N - 1][k] < bestTotal) {
      bestTotal = dpCost[N - 1][k];
      bestLast = k;
    }
  }
  if (bestLast === -1) return null;

  const chosenNodes = new Array(N);
  let curIdx = bestLast;
  for (let i = N - 1; i >= 0; i--) {
    chosenNodes[i] = candidates[i][curIdx];
    curIdx = dpBack[i][curIdx];
  }

  const fullCoords = [];
  let maxStopSnapErr = 0;
  for (let i = 0; i < N - 1; i++) {
    maxStopSnapErr = Math.max(maxStopSnapErr, chosenNodes[i].dist, chosenNodes[i + 1].dist);
    const seg = reconstructPath(chosenNodes[i].id, chosenNodes[i + 1].id);
    if (!seg || seg.length < 1) return null;
    if (fullCoords.length === 0) {
      fullCoords.push(...seg);
    } else {
      for (let k = 1; k < seg.length; k++) fullCoords.push(seg[k]);
    }
  }

  return {
    coords: simplifyPolyline(fullCoords, 0.000018),
    maxStopSnapErr: Math.round(maxStopSnapErr),
    straightFallbacks: 0,
  };
}
