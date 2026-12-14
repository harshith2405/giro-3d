import { currentBoundaryMethod, traceCurrentFeature } from "./currentVolumeBoundary.js";
import { primaryRasterKey, savePrimaryAreas } from "../services/primaryAreas.js";
import { groupTouchingPrimaryAreas, growPrimaryCells, inspectPrimaryGrowth, regridPrimaryCore } from "./primaryGrowth.js";
// src/tools/zoneDetection.js
// Autonomous Spatial Cut & Fill Zone Extraction, Interactive SVG Vector Overlays, KML & PDF Exporters

import { Vector3 } from "three";
import proj4 from "proj4";
import { state, setLiveGuidance } from "../core/state.js";
import { projectToScreen, setCameraTopDown } from "../core/camera.js";
import { getDrapedPolygon3DPoints } from "./drapedMath.js";
import { generateSingleZonePDFReport, generateAllZonesSummaryPDFReport } from "../services/miningReport.js";

/**
 * Simplifies a polyline or polygon ring using Douglas-Peucker to eliminate raster staircases.
 * @param {Array<{x: number, y: number}>} points - Ordered 2D vertices.
 * @param {number} tolerance - Maximum perpendicular deviation in coordinate units.
 * @returns {Array<{x: number, y: number}>} Simplified vertex list.
 */
function simplifyDouglasPeucker(points, tolerance) {
  if (points.length <= 3) return points;

  /** Computes squared 2D Euclidean distance between two points (avoids sqrt overhead). */
  function getSqDist(p1, p2) {
    const dx = p1.x - p2.x;
    const dy = p1.y - p2.y;
    return dx * dx + dy * dy;
  }

  /** Computes squared perpendicular distance from a point to a 2D line segment. */
  function getSqSegDist(p, p1, p2) {
    let x = p1.x, y = p1.y;
    let dx = p2.x - x, dy = p2.y - y;

    if (dx !== 0 || dy !== 0) {
      const t = ((p.x - x) * dx + (p.y - y) * dy) / (dx * dx + dy * dy);
      if (t > 1) {
        x = p2.x;
        y = p2.y;
      } else if (t > 0) {
        x += dx * t;
        y += dy * t;
      }
    }
    dx = p.x - x;
    dy = p.y - y;
    return dx * dx + dy * dy;
  }

  const sqTolerance = tolerance * tolerance;

  /** Recursively appends vertices exceeding the squared distance tolerance between endpoints. */
  function simplifyDPStep(pts, first, last, simplified) {
    let maxSqDist = sqTolerance;
    let index = -1;

    for (let i = first + 1; i < last; i++) {
      const sqDist = getSqSegDist(pts[i], pts[first], pts[last]);
      if (sqDist > maxSqDist) {
        index = i;
        maxSqDist = sqDist;
      }
    }

    if (maxSqDist > sqTolerance) {
      if (index - first > 1) simplifyDPStep(pts, first, index, simplified);
      simplified.push(pts[index]);
      if (last - index > 1) simplifyDPStep(pts, index, last, simplified);
    }
  }

  const simplified = [points[0]];
  simplifyDPStep(points, 0, points.length - 1, simplified);
  simplified.push(points[points.length - 1]);
  return simplified;
}

/**
 * Ray-casting 2D point-in-polygon check in EPSG:3395 geographic coordinates.
 * Uses an epsilon denominator guard (1e-12) to avoid division by zero on horizontal edges.
 */
function pointInPolygon2D(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    const intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Returns an active boundary filter (KML polygon, ROI polygon, or clipped extent) if present.
 */
function getActiveBoundaryFilter() {
  if (state.kmlWorldPoints && state.kmlWorldPoints.length >= 3) {
    return { type: "poly", poly: state.kmlWorldPoints };
  }
  if (state.roiPolyPoints && state.roiPolyPoints.length >= 3) {
    return { type: "poly", poly: state.roiPolyPoints };
  }
  if (state.isTerrainClippedToRoi && state.map?.extent) {
    const ext = state.map.extent;
    return { type: "bbox", minX: ext.minX, maxX: ext.maxX, minY: ext.minY, maxY: ext.maxY };
  }
  return null;
}

/**
 * Light 3x3 Gaussian-weighted smoothing on valid pixels to suppress 1-pixel lidar spikes
 * and jagged edges while preserving raw elevation differences for exact volume integration.
 */
function smoothDifferenceGrid(diffs, validMask, W, H) {
  const out = new Float32Array(W * H);
  for (let r = 1; r < H - 1; r++) {
    const row = r * W;
    for (let c = 1; c < W - 1; c++) {
      const idx = row + c;
      if (validMask[idx] !== 1) continue;
      let sum = diffs[idx] * 4;
      let wSum = 4;

      const nIdx = [idx - 1, idx + 1, idx - W, idx + W];
      for (let k = 0; k < 4; k++) {
        if (validMask[nIdx[k]] === 1) {
          sum += diffs[nIdx[k]] * 2;
          wSum += 2;
        }
      }
      const dIdx = [idx - W - 1, idx - W + 1, idx + W - 1, idx + W + 1];
      for (let k = 0; k < 4; k++) {
        if (validMask[dIdx[k]] === 1) {
          sum += diffs[dIdx[k]];
          wSum += 1;
        }
      }
      out[idx] = sum / wSum;
    }
  }
  return out;
}

/**
 * Splits a huge connected cluster (> 20,000 m²) into operational zones along elevation valleys
 * via seeded watershed; enforces 75 m peak spacing so elongated stockpiles stay intact.
 */
function splitClusterByWatershed(clusterIndices, smoothDiffs, W, H, cellW, cellH, pixelArea, threshold) {
  let minC = W, maxC = 0, minR = H, maxR = 0;
  for (let i = 0; i < clusterIndices.length; i++) {
    const idx = clusterIndices[i];
    const r = Math.floor(idx / W);
    const c = idx % W;
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
  }

  const subW = maxC - minC + 1;
  const subH = maxR - minR + 1;
  const subSize = subW * subH;
  const inCluster = new Uint8Array(subSize);
  const absVal = new Float32Array(subSize);

  for (let i = 0; i < clusterIndices.length; i++) {
    const idx = clusterIndices[i];
    const r = Math.floor(idx / W) - minR;
    const c = (idx % W) - minC;
    const sIdx = r * subW + c;
    inCluster[sIdx] = 1;
    absVal[sIdx] = Math.abs(smoothDiffs[idx]);
  }

  // Find local maxima with significant relief above the threshold
  const minPeakHeight = threshold + 1.2;
  const candidates = [];
  for (let r = 1; r < subH - 1; r++) {
    for (let c = 1; c < subW - 1; c++) {
      const sIdx = r * subW + c;
      if (inCluster[sIdx] !== 1) continue;
      const v = absVal[sIdx];
      if (v < minPeakHeight) continue;

      let isMax = true;
      for (let dr = -1; dr <= 1 && isMax; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          const nIdx = (r + dr) * subW + (c + dc);
          if (inCluster[nIdx] === 1 && absVal[nIdx] > v) {
            isMax = false;
            break;
          }
        }
      }
      if (isMax) {
        candidates.push({ sIdx, r, c, v });
      }
    }
  }

  if (candidates.length < 2) return [clusterIndices];

  // Non-maximum suppression: peaks must be >= 75m apart so elongated stockpiles stay intact
  candidates.sort((a, b) => b.v - a.v);
  const minPeakDistSq = 75 * 75;
  const peaks = [];
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    let tooClose = false;
    for (let j = 0; j < peaks.length; j++) {
      const dx = (cand.c - peaks[j].c) * cellW;
      const dy = (cand.r - peaks[j].r) * cellH;
      if (dx * dx + dy * dy < minPeakDistSq) {
        tooClose = true;
        break;
      }
    }
    if (!tooClose) peaks.push(cand);
  }

  if (peaks.length < 2) return [clusterIndices];

  // Seeded Watershed: process cluster pixels in descending height order
  const labels = new Int32Array(subSize);
  const sortedCluster = [];
  for (let i = 0; i < clusterIndices.length; i++) {
    const idx = clusterIndices[i];
    const r = Math.floor(idx / W) - minR;
    const c = (idx % W) - minC;
    sortedCluster.push(r * subW + c);
  }
  sortedCluster.sort((a, b) => absVal[b] - absVal[a]);

  // Seed each peak with its unique label
  const queue = [];
  for (let p = 0; p < peaks.length; p++) {
    labels[peaks[p].sIdx] = p + 1;
    queue.push(peaks[p].sIdx);
  }

  // Multi-pass priority flood from peaks down along height ridges
  const dC = [-1, 1, 0, 0];
  const dR = [0, 0, -1, 1];
  let changed = true;
  let pass = 0;
  while (changed && pass < 250) {
    changed = false;
    pass++;
    for (let i = 0; i < sortedCluster.length; i++) {
      const sIdx = sortedCluster[i];
      if (labels[sIdx] !== 0) continue;
      const r = Math.floor(sIdx / subW);
      const c = sIdx % subW;

      let bestLabel = 0;
      let bestScore = -1;
      for (let k = 0; k < 4; k++) {
        const nc = c + dC[k];
        const nr = r + dR[k];
        if (nc < 0 || nc >= subW || nr < 0 || nr >= subH) continue;
        const nIdx = nr * subW + nc;
        if (labels[nIdx] > 0 && absVal[nIdx] > bestScore) {
          bestScore = absVal[nIdx];
          bestLabel = labels[nIdx];
        }
      }
      if (bestLabel > 0) {
        labels[sIdx] = bestLabel;
        changed = true;
      }
    }
  }

  const groups = new Map();
  for (let i = 0; i < clusterIndices.length; i++) {
    const idx = clusterIndices[i];
    const r = Math.floor(idx / W) - minR;
    const c = (idx % W) - minC;
    const lbl = labels[r * subW + c] || 1;
    let arr = groups.get(lbl);
    if (!arr) {
      arr = [];
      groups.set(lbl, arr);
    }
    arr.push(idx);
  }

  return Array.from(groups.values());
}

/**
 * Extracts smooth sub-pixel closed contours (outer perimeter + inner holes)
 * using Marching Squares on a padded scalar field F where inside > 0 and outside < 0.
 */
function extractContoursMarchingSquares(clusterIndices, smoothDiffs, W, H, threshold) {
  let minC = W, maxC = 0, minR = H, maxR = 0;
  for (let i = 0; i < clusterIndices.length; i++) {
    const idx = clusterIndices[i];
    const r = Math.floor(idx / W);
    const c = idx % W;
    if (c < minC) minC = c;
    if (c > maxC) maxC = c;
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
  }

  // Pad by 1 pixel on all sides so outer boundary always closes cleanly
  const padMinC = minC - 1;
  const padMinR = minR - 1;
  const gw = (maxC - minC) + 3;
  const gh = (maxR - minR) + 3;
  const field = new Float32Array(gw * gh);
  const memberSet = new Set(clusterIndices);

  for (let gr = 0; gr < gh; gr++) {
    const r = padMinR + gr;
    for (let gc = 0; gc < gw; gc++) {
      const c = padMinC + gc;
      const fIdx = gr * gw + gc;
      if (r < 0 || r >= H || c < 0 || c >= W) {
        field[fIdx] = -0.25;
        continue;
      }
      const wIdx = r * W + c;
      const absD = Math.abs(smoothDiffs[wIdx]);
      if (memberSet.has(wIdx)) {
        field[fIdx] = Math.max(0.12, absD - threshold);
      } else {
        field[fIdx] = absD < threshold ? -Math.max(0.12, threshold - absD) : -0.25;
      }
    }
  }

  /**
   * Linearly interpolates a clamped [0.05, 0.95] crossing fraction along a grid edge.
   * Clamping prevents degenerate zero-length contour segments near grid vertices.
   */
  const interp = (v1, v2) => {
    const denom = v1 - v2;
    if (Math.abs(denom) < 1e-6) return 0.5;
    return Math.max(0.05, Math.min(0.95, v1 / denom));
  };

  /** Quantizes contour coordinates to 1/1000 px keys for reliable segment chaining. */
  const keyOf = (c, r) => `${Math.round(c * 1000)},${Math.round(r * 1000)}`;
  const adj = new Map();
  /** Registers a directed contour segment in the adjacency map, ignoring zero-length edges. */
  const addSeg = (p1, p2) => {
    const k1 = keyOf(p1.c, p1.r);
    const k2 = keyOf(p2.c, p2.r);
    if (k1 === k2) return;
    let list = adj.get(k1);
    if (!list) {
      list = [];
      adj.set(k1, list);
    }
    list.push({ p1, p2, k2 });
  };

  // Marching Squares over cell centers (each square spans [gc, gc+1] x [gr, gr+1])
  for (let gr = 0; gr < gh - 1; gr++) {
    for (let gc = 0; gc < gw - 1; gc++) {
      const tl = field[gr * gw + gc];
      const tr = field[gr * gw + (gc + 1)];
      const br = field[(gr + 1) * gw + (gc + 1)];
      const bl = field[(gr + 1) * gw + gc];

      const idx =
        (tl > 0 ? 8 : 0) |
        (tr > 0 ? 4 : 0) |
        (br > 0 ? 2 : 0) |
        (bl > 0 ? 1 : 0);

      if (idx === 0 || idx === 15) continue;

      // Pixel-center coordinates in global raster space
      const cx = padMinC + gc + 0.5;
      const cy = padMinR + gr + 0.5;

      const top = { c: cx + interp(tl, tr), r: cy };
      const right = { c: cx + 1, r: cy + interp(tr, br) };
      const bottom = { c: cx + interp(bl, br), r: cy + 1 };
      const left = { c: cx, r: cy + interp(tl, bl) };

      const centerAvg = (tl + tr + br + bl) * 0.25;

      switch (idx) {
        case 1: addSeg(left, bottom); break;
        case 2: addSeg(bottom, right); break;
        case 3: addSeg(left, right); break;
        case 4: addSeg(right, top); break;
        case 5:
          if (centerAvg > 0) { addSeg(left, top); addSeg(right, bottom); }
          else { addSeg(left, bottom); addSeg(right, top); }
          break;
        case 6: addSeg(bottom, top); break;
        case 7: addSeg(left, top); break;
        case 8: addSeg(top, left); break;
        case 9: addSeg(top, bottom); break;
        case 10:
          if (centerAvg > 0) { addSeg(top, right); addSeg(bottom, left); }
          else { addSeg(top, left); addSeg(bottom, right); }
          break;
        case 11: addSeg(top, right); break;
        case 12: addSeg(right, left); break;
        case 13: addSeg(right, bottom); break;
        case 14: addSeg(bottom, left); break;
      }
    }
  }

  // Chain segments into closed loops
  const loops = [];
  const used = new Set();

  for (const [startK, list] of adj) {
    for (let s = 0; s < list.length; s++) {
      const firstSeg = list[s];
      const segId = `${startK}->${firstSeg.k2}`;
      if (used.has(segId)) continue;

      const loop = [firstSeg.p1];
      used.add(segId);
      let currK = firstSeg.k2;
      let currPt = firstSeg.p2;
      let safety = 25000;

      while (currK !== startK && safety-- > 0) {
        loop.push(currPt);
        const nextList = adj.get(currK);
        if (!nextList) break;

        let picked = null;
        for (let n = 0; n < nextList.length; n++) {
          const cand = nextList[n];
          const cId = `${currK}->${cand.k2}`;
          if (!used.has(cId)) {
            picked = cand;
            used.add(cId);
            break;
          }
        }
        if (!picked) break;
        currK = picked.k2;
        currPt = picked.p2;
      }

      if (loop.length >= 4 && currK === startK) {
        loops.push(loop);
      }
    }
  }

  return loops;
}

/**
 * Computes volume, area, relief, centroid, and boundary rings for a clustered zone.
 * Integrates raw elevation diffs rather than smoothed values so volume totals stay exact.
 * @param {Array<number>} subIndices - Raster cell indices belonging to the cluster.
 * @param {"cut"|"fill"} type - Zone polarity.
 * @param {number} threshold - Minimum elevation difference used for contour tracing.
 * @param {number} minVolume - Minimum cubic meter volume required to keep the zone.
 * @param {Object} context - Cached raster and smoothed difference context.
 * @param {number} [minimumHoleArea=300] - Minimum inner hole area (m²) to preserve.
 * @returns {Object|null} Measured zone object, or null if below minVolume or untraceable.
 */
function measureZone(subIndices, type, threshold, minVolume, context, minimumHoleArea = 300) {
  const { data, smoothDiffs } = context;
  const { width: W, height: H, bbox, diffs, pastSurveyKey } = data;
  const [minX, minY, maxX, maxY] = bbox;
  const cellW = (maxX - minX) / W;
  const cellH = (maxY - minY) / H;
  const pixelArea = cellW * cellH;
  const clusterArea = subIndices.length * pixelArea;
  let sumVol = 0;
  let maxRelief = 0;
  let sumX = 0;
  let sumY = 0;

  for (let i = 0; i < subIndices.length; i++) {
    const pIdx = subIndices[i];
    const absVal = Math.abs(diffs[pIdx]);

    sumVol += absVal * pixelArea;
    if (absVal > maxRelief) maxRelief = absVal;

    const pR = Math.floor(pIdx / W);
    const pC = pIdx % W;
    sumX += minX + (pC + 0.5) * cellW;
    sumY += maxY - (pR + 0.5) * cellH;
  }

  if (sumVol < minVolume) return null;

  const rings = traceZoneRings(subIndices, smoothDiffs, W, H, bbox, threshold, minimumHoleArea);
  if (!rings) return null;

  const centroid = {
    x: sumX / subIndices.length,
    y: sumY / subIndices.length
  };

  return {
    type,
    volume: sumVol,
    netVolume: type === "cut" ? sumVol : -sumVol,
    area: clusterArea,
    pixelCount: subIndices.length,
    maxRelief,
    meanRelief: sumVol / clusterArea,
    ...rings,
    centroid,
    currentSurvey: state.activeProject?.displayName || "November 2026",
    pastSurvey: data.pastSurveyName || pastSurveyKey || "Previous Survey"
  };
}

/**
 * Extracts and simplifies geographic outer and inner hole rings from cluster Marching Squares loops.
 * @param {Array<number>} subIndices - Cluster cell indices.
 * @param {Float32Array} smoothDiffs - Smoothed elevation difference raster.
 * @param {number} W - Raster width in pixels.
 * @param {number} H - Raster height in pixels.
 * @param {Array<number>} bbox - Geographic bounding box [minX, minY, maxX, maxY].
 * @param {number} threshold - Elevation difference contour level.
 * @param {number} minimumHoleArea - Minimum inner hole area (m²) to retain.
 * @returns {{points: Array<{x: number, y: number}>, holes: Array<Array<{x: number, y: number}>>}|null}
 */
function traceZoneRings(subIndices, smoothDiffs, W, H, bbox, threshold, minimumHoleArea) {
  const [minX, minY, maxX, maxY] = bbox;
  const cellW = (maxX - minX) / W;
  const cellH = (maxY - minY) / H;
  const pixelArea = cellW * cellH;
  const loops = extractContoursMarchingSquares(subIndices, smoothDiffs, W, H, threshold);
  if (loops.length === 0) return null;

  /** Computes unsigned shoelace area in raster grid units to distinguish outer ring from holes. */
  const loopArea = (pts) => {
    let a = 0;
    for (let j = 0; j < pts.length; j++) {
      const nxt = (j + 1) % pts.length;
      a += pts[j].c * pts[nxt].r - pts[nxt].c * pts[j].r;
    }
    return Math.abs(a) * 0.5;
  };

  loops.sort((a, b) => loopArea(b) - loopArea(a));
  const outerLoop = loops[0];

  const holeLoops = loops.slice(1).filter(l => loopArea(l) * pixelArea >= minimumHoleArea);

  /** Converts a grid-space loop to a closed, Douglas-Peucker simplified EPSG:3395 ring. */
  const toGeoRing = (loop) => {
    const geo = loop.map(p => ({
      x: minX + p.c * cellW,
      y: maxY - p.r * cellH
    }));
    if (geo.length > 0 && (geo[0].x !== geo[geo.length - 1].x || geo[0].y !== geo[geo.length - 1].y)) {
      geo.push({ x: geo[0].x, y: geo[0].y });
    }
    return simplifyDouglasPeucker(geo, Math.max(0.8, cellW * 0.6));
  };

  const simplifiedGeoPoints = toGeoRing(outerLoop);
  if (simplifiedGeoPoints.length < 4) return null;

  const holes = holeLoops.map(toGeoRing).filter(h => h.length >= 4);
  return { points: simplifiedGeoPoints, holes };
}

/**
 * Estimates a current-survey footprint boundary for a primary zone using the active terrain grid.
 * @param {Object} zone - Target primary zone.
 * @returns {Object} Proposed current boundary feature data.
 */
export function proposePrimaryVolumeBoundary(zone) {
  const terrain = state.ibmGrowthContext?.data?.currentTerrain;
  if (!terrain) throw new Error("Load the current survey with Detect Change to estimate a current boundary.");
  return traceCurrentFeature(terrain, zone);
}

/**
 * Regrids saved primary area seed cells onto the current survey difference raster.
 * Caches coreSource before regridding so coarser temporary overviews do not degrade original seeds.
 * @param {Object} record - Primary areas record from state.
 * @param {Object} context - Active raster and smoothed diff context.
 */
function alignPrimaryAreas(record, context) {
  if (!record) return;
  const raster = primaryRasterKey(context.data);
  if (record.raster === raster) return;
  const claimed = new Set();
  for (const area of record.zones) {
    for (const zone of area.sourceAreas || [area]) {
      // Preserve the original seed cells when a temporary overview is coarser.
      zone.coreSource ??= { raster: record.raster, cells: zone.coreCells };
      const cells = regridPrimaryCore(zone.coreSource, context.data, zone.type, claimed);
      const metrics = cells.length && measureZone(cells, zone.type, zone.coreHeight ?? 0, 0, context);
      zone.coreCells = metrics ? cells : [];
      if (metrics) {
        zone.coreMetrics = metrics;
        for (const cell of cells) claimed.add(cell);
      }
      delete zone.reviewedExtensions;
    }
    if (area.sourceAreas) area.coreCells = area.sourceAreas.flatMap(zone => zone.coreCells);
  }
  record.raster = raster;
}

/**
 * Clusters valid difference pixels into Cut/Fill zones, splits large clusters (>2 ha) by watershed,
 * and updates state.ibmDetectedZones. Uses 3-px border/NoData erosion and 4-connectivity to prevent diagonal merges.
 * @param {Object|null} [diffHeatmapData=null] - Cached difference raster data, or null to use state cache.
 * @param {Object} [options={}] - Optional threshold, minArea, and minVolume overrides.
 * @returns {Array<Object>} Filtered list of detected Cut and Fill zone objects.
 */
export function detectCutFillZones(diffHeatmapData = null, options = {}) {
  const data = diffHeatmapData || state.cachedDiffHeatmapData;
  if (!data || !data.diffs || !data.validMask) return [];

  const { width: W, height: H, bbox, diffs, validMask, pastSurveyKey } = data;
  const threshold = Math.max(0, options.threshold != null ? options.threshold : (state.ibmZoneThreshold != null ? state.ibmZoneThreshold : 1.5));
  state.ibmZoneThreshold = threshold;
  const minArea = Math.max(50, options.minArea != null ? options.minArea : 500);
  const minVolume = Math.max(25, options.minVolume != null ? options.minVolume : 250);

  const minX = bbox[0];
  const minY = bbox[1];
  const maxX = bbox[2];
  const maxY = bbox[3];

  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const cellW = spanX / W;
  const cellH = spanY / H;
  const pixelArea = cellW * cellH;

  const totalPixels = W * H;
  const visited = new Uint8Array(totalPixels);
  const boundaryFilter = getActiveBoundaryFilter();

  // Border, NoData erosion, and optional KML/ROI boundary clipping
  const erodedMask = new Uint8Array(totalPixels);
  const BORDER_BUFFER = 3;

  for (let r = BORDER_BUFFER; r < H - BORDER_BUFFER; r++) {
    const rowOffset = r * W;
    const py = maxY - (r + 0.5) * cellH;
    if (boundaryFilter?.type === "bbox" && (py < boundaryFilter.minY || py > boundaryFilter.maxY)) continue;

    for (let c = BORDER_BUFFER; c < W - BORDER_BUFFER; c++) {
      const idx = rowOffset + c;
      if (validMask[idx] !== 1) continue;

      if (
        validMask[idx - 1] !== 1 ||
        validMask[idx + 1] !== 1 ||
        validMask[idx - W] !== 1 ||
        validMask[idx + W] !== 1 ||
        validMask[idx - W - 1] !== 1 ||
        validMask[idx - W + 1] !== 1 ||
        validMask[idx + W - 1] !== 1 ||
        validMask[idx + W + 1] !== 1 ||
        validMask[idx - 2] !== 1 ||
        validMask[idx + 2] !== 1 ||
        validMask[idx - 2 * W] !== 1 ||
        validMask[idx + 2 * W] !== 1
      ) {
        continue;
      }

      if (boundaryFilter) {
        const px = minX + (c + 0.5) * cellW;
        if (boundaryFilter.type === "bbox") {
          if (px < boundaryFilter.minX || px > boundaryFilter.maxX) continue;
        } else if (boundaryFilter.type === "poly") {
          if (!pointInPolygon2D(px, py, boundaryFilter.poly)) continue;
        }
      }

      erodedMask[idx] = 1;
    }
  }

  // Smooth diffs lightly for clean clustering & contours (raw diffs still used for exact volumes)
  const smoothDiffs = smoothDifferenceGrid(diffs, validMask, W, H);
  const context = { data, smoothDiffs, mask: erodedMask };
  state.ibmGrowthContext = context;
  alignPrimaryAreas(state.ibmPrimaryRecord, context);
  state.ibmAreaTab = "detected";
  state.ibmPromotionMessage = "";
  state.ibmEdgePreview = null;
  clearIbmZoneInspection();
  const rawZones = [];

  // Strict 4-connectivity stops diagonal corner-touching pixels from merging separate zones
  const dCols = [-1, 1, 0, 0];
  const dRows = [0, 0, -1, 1];
  const SPLIT_AREA_THRESHOLD = 20000; // Split huge merged clusters (> 2 hectares) by heatmap peaks

  for (let r = BORDER_BUFFER; r < H - BORDER_BUFFER; r++) {
    const rowOffset = r * W;
    for (let c = BORDER_BUFFER; c < W - BORDER_BUFFER; c++) {
      const idx = rowOffset + c;
      if (erodedMask[idx] !== 1 || visited[idx] === 1) continue;

      const dZ = smoothDiffs[idx];
      let type = null;
      if (dZ > threshold) type = "cut";
      else if (dZ < -threshold) type = "fill";

      if (!type) {
        visited[idx] = 1;
        continue;
      }

      // 4-connected BFS clustering
      const clusterIndices = [];
      const queue = [idx];
      visited[idx] = 1;

      let minC = c, maxC = c, minR = r, maxR = r;
      let qHead = 0;

      while (qHead < queue.length) {
        const currIdx = queue[qHead++];
        clusterIndices.push(currIdx);

        const currR = Math.floor(currIdx / W);
        const currC = currIdx % W;

        if (currC < minC) minC = currC;
        if (currC > maxC) maxC = currC;
        if (currR < minR) minR = currR;
        if (currR > maxR) maxR = currR;

        for (let k = 0; k < 4; k++) {
          const nC = currC + dCols[k];
          const nR = currR + dRows[k];
          if (nC < BORDER_BUFFER || nC >= W - BORDER_BUFFER || nR < BORDER_BUFFER || nR >= H - BORDER_BUFFER) continue;

          const nIdx = nR * W + nC;
          if (erodedMask[nIdx] !== 1 || visited[nIdx] === 1) continue;

          const nDZ = smoothDiffs[nIdx];
          const isMatch = (type === "cut" && nDZ > threshold) || (type === "fill" && nDZ < -threshold);
          if (isMatch) {
            visited[nIdx] = 1;
            queue.push(nIdx);
          }
        }
      }

      const spanCols = maxC - minC + 1;
      const spanRows = maxR - minR + 1;
      if (spanCols <= 2 || spanRows <= 2) continue;

      const rawArea = clusterIndices.length * pixelArea;
      if (rawArea < minArea) continue;

      // Split huge merged areas along elevation valleys using Watershed from heatmap peaks
      const subClusters = rawArea > SPLIT_AREA_THRESHOLD
        ? splitClusterByWatershed(clusterIndices, smoothDiffs, W, H, cellW, cellH, pixelArea, threshold)
        : [clusterIndices];

      for (let sc = 0; sc < subClusters.length; sc++) {
        const subIndices = subClusters[sc];
        const clusterArea = subIndices.length * pixelArea;
        if (clusterArea < minArea) continue;

        const zone = measureZone(subIndices, type, threshold, minVolume, context);
        if (zone) rawZones.push({ ...zone, coreCells: subIndices });

      }
    }
  }

  // Separate and sort Cut & Fill zones descending by volume
  const cutZones = rawZones.filter(z => z.type === "cut").sort((a, b) => b.volume - a.volume);
  const fillZones = rawZones.filter(z => z.type === "fill").sort((a, b) => b.volume - a.volume);

  // Assign human-readable identifiers
  cutZones.forEach((z, idx) => {
    z.id = `cut_zone_${idx + 1}`;
    z.zoneIndex = idx + 1;
    z.title = `Cut Zone #${String(idx + 1).padStart(2, "0")} (Stockpile / Dump)`;
    z.categoryLabel = "Stockpile / Dump (Material to Cut)";
  });

  fillZones.forEach((z, idx) => {
    z.id = `fill_zone_${idx + 1}`;
    z.zoneIndex = idx + 1;
    z.title = `Fill Zone #${String(idx + 1).padStart(2, "0")} (Pit Bench / Void)`;
    z.categoryLabel = "Pit Bench / Void (Volume to Fill)";
  });

  state.ibmAllDetectedZones = {
    cut: cutZones,
    fill: fillZones,
    all: [...cutZones, ...fillZones]
  };
  state.ibmZonesClipped = Boolean(boundaryFilter);

  console.log(`[ZoneDetection] Successfully auto-detected ${cutZones.length} Cut zones and ${fillZones.length} Fill zones (Min Area: ${minArea}m², Clipped: ${state.ibmZonesClipped}).`);
  return applyIbmZoneFilters();
}

/**
 * Grows committed primary areas to the target edge elevation threshold and prepares extension patch previews.
 * @param {number} edge - Elevation threshold (m) for outward primary footprint growth.
 */
export function previewPrimaryEdges(edge) {
  const context = state.ibmGrowthContext;
  const committed = state.ibmPrimaryRecord.zones;
  const sources = [];
  const fixed = [];
  for (const area of committed) {
    const members = area.sourceAreas || [area];
    if (members.every(zone => zone.coreCells.length)) sources.push(...members);
    else fixed.push(area);
  }
  if (!sources.length) throw new Error("These saved areas fall outside the usable cells on this terrain grid.");
  const seeds = sources.concat(fixed.map(zone => ({ ...zone, primary: false })));
  const grown = growPrimaryCells(seeds, context, edge);
  const lookAhead = growPrimaryCells(seeds, context, Math.max(0, edge - 0.05));
  const preview = { edge, sources, committed, fixed, reviews: new Map() };
  for (const [zone, cells] of grown) {
    const review = inspectPrimaryGrowth(zone, cells, lookAhead.get(zone), context, edge);
    for (const patch of review.patches) {
      patch.included = zone.reviewedExtensions?.edge === edge && zone.reviewedExtensions.anchors.includes(patch.anchor);
      patch.geometry = measureZone(patch.cells, zone.type, edge, 0, context);
      if (!patch.geometry) throw new Error("Could not trace an extension of " + zone.title);
    }
    preview.reviews.set(zone.id, review);
  }
  updateReviewedFootprints(preview);
  state.ibmEdgePreview = preview;
}

/**
 * Merges updated geometry metrics into a zone and clears cached 3D draped rings.
 * Marks currentVolume.previousFootprint when the footprint rings changed so stale volumes are flagged.
 */
function withRefinedFootprint(zone, metrics) {
  const updated = { ...zone, ...metrics, draped3DPoints: null, draped3DHoles: null };
  if (JSON.stringify(zone.points) !== JSON.stringify(metrics.points) ||
      JSON.stringify(zone.holes) !== JSON.stringify(metrics.holes)) {
    if (zone.currentVolume) updated.currentVolume = { ...zone.currentVolume, previousFootprint: true };
    delete updated.groundVolume;
  }
  return updated;
}

/**
 * Recomputes refined primary footprints from accepted patches and merges touching primary areas.
 * @param {Object} preview - Active primary edge-growth preview state.
 */
function updateReviewedFootprints(preview) {
  const context = state.ibmGrowthContext;
  const footprints = preview.sources.map(zone => {
    const review = preview.reviews.get(zone.id);
    const included = review.patches.filter(patch => patch.included);
    const cells = review.accepted.concat(...included.map(patch => patch.cells));
    const metrics = cells.length === zone.coreCells.length ? zone.coreMetrics :
      measureZone(cells, zone.type, preview.edge, 0, context);
    if (!metrics) throw new Error("Could not trace the boundary for " + zone.title);
    const refined = withRefinedFootprint(zone, metrics);
    refined.reviewedExtensions = { edge: preview.edge, anchors: included.map(patch => patch.anchor) };
    return { zone: refined, cells };
  });
  const groups = groupTouchingPrimaryAreas(footprints, context.data.width);
  const leaders = new Map();
  const refinedIds = new Set();
  const merges = [];
  const areas = groups.map(group => {
    const sources = group.map(({ zone }) => zone);
    const first = sources[0];
    refinedIds.add(first.id);
    if (group.length === 1) return first;

    const sameGroup = preview.committed.find(zone => zone.id === first.id &&
      zone.sourceAreas?.length === sources.length &&
      zone.sourceAreas.every((source, index) => source.id === sources[index].id));
    const cells = [...new Set(group.flatMap(footprint => footprint.cells))];
    const metrics = measureZone(cells, first.type, preview.edge, 0, context, 0);
    if (!metrics) throw new Error("Could not trace the merged boundary for " + first.title);
    for (const source of sources) leaders.set(source.id, first.id);
    if (!sameGroup) merges.push(sources);
    return {
      ...withRefinedFootprint(sameGroup || first, metrics),
      coreCells: [...new Set(sources.flatMap(source => source.coreCells))],
      sourceAreas: sources
    };
  });
  Object.assign(preview, { areas: areas.concat(preview.fixed), leaders, refinedIds, merges });
}

/**
 * Toggles an extension patch on the primary edge preview and rolls back if boundary tracing fails.
 * @param {Object} zone - Primary zone being reviewed.
 * @param {number} index - Patch index within the zone's review patches.
 * @param {boolean} included - Whether to include the patch in the refined footprint.
 */
export function togglePrimaryExtension(zone, index, included) {
  const preview = state.ibmEdgePreview;
  const patch = preview.reviews.get(zone.id).patches[index];
  const previous = patch.included;
  patch.included = included;
  try {
    updateReviewedFootprints(preview);
  } catch (error) {
    patch.included = previous;
    throw error;
  }
  applyIbmZoneFilters();
}

/**
 * Commits reviewed primary edge-growth footprints to state.ibmPrimaryRecord and persists them.
 */
export function applyPrimaryEdges() {
  const preview = state.ibmEdgePreview;
  if (!preview) return;
  const record = state.ibmPrimaryRecord;
  record.zones = preview.areas;
  record.edge = preview.edge;
  state.ibmEdgePreview = null;
  applyIbmZoneFilters();
  savePrimaryAreas();
}

/**
 * Applies active type, preset, area/volume, and sort filters to detected or primary zones.
 * Updates state.ibmDetectedZones, the SVG overlay, and the sidebar list without re-clustering.
 * @returns {Array<Object>} Filtered and sorted zone list.
 */
export function applyIbmZoneFilters() {
  const store = state.ibmAllDetectedZones;
  if (!store || !store.all) {
    state.ibmDetectedZones = [];
    updateIbmZonesSvg();
    if (typeof window.renderIbmZonesList === "function") window.renderIbmZonesList();
    return [];
  }

  const primaryCells = new Map();
  const record = state.ibmPrimaryRecord;
  if (record && record.raster === primaryRasterKey(state.ibmGrowthContext.data)) {
    for (const zone of record.zones) {
      for (const cell of zone.coreCells) primaryCells.set(cell, zone);
    }
  }
  for (const zone of store.all) {
    const sharedCell = zone.coreCells.find(cell => primaryCells.has(cell));
    const primaryZone = primaryCells.get(sharedCell);
    zone.primary = Boolean(primaryZone);
    zone.primaryAreaName = primaryZone?.customName;
  }

  const typeFilter = state.ibmZoneFilter || "all"; // "all" | "cut" | "fill"
  const preset = state.ibmZonePreset || "1000m"; // "top5" | "top10" | "1000m" | "2500m" | "all" | "custom"
  const minArea = state.ibmMinAreaFilter ?? 1000;
  const minVol = state.ibmMinVolumeFilter || 500;

  let candidatesCut = [...store.cut];
  let candidatesFill = [...store.fill];

  if (preset === "1000m") {
    candidatesCut = candidatesCut.filter(z => z.area >= 1000 && z.volume >= 500);
    candidatesFill = candidatesFill.filter(z => z.area >= 1000 && z.volume >= 500);
  } else if (preset === "2500m") {
    candidatesCut = candidatesCut.filter(z => z.area >= 2500 && z.volume >= 1000);
    candidatesFill = candidatesFill.filter(z => z.area >= 2500 && z.volume >= 1000);
  } else if (preset === "custom") {
    candidatesCut = candidatesCut.filter(z => z.area >= minArea && z.volume >= minVol);
    candidatesFill = candidatesFill.filter(z => z.area >= minArea && z.volume >= minVol);
  }

  if (preset === "top5") {
    candidatesCut = candidatesCut.slice(0, 5);
    candidatesFill = candidatesFill.slice(0, 5);
  } else if (preset === "top10") {
    candidatesCut = candidatesCut.slice(0, 10);
    candidatesFill = candidatesFill.slice(0, 10);
  }

  let finalZones = [];
  if (typeFilter === "cut") {
    finalZones = candidatesCut;
  } else if (typeFilter === "fill") {
    finalZones = candidatesFill;
  } else {
    finalZones = [...candidatesCut, ...candidatesFill];
  }

  // Sort by selected metric (volume, area, or maxRelief)
  const sortBy = state.ibmZoneSortBy || "volume";
  finalZones.sort((a, b) => {
    if (sortBy === "area") return b.area - a.area;
    if (sortBy === "relief") return b.maxRelief - a.maxRelief;
    return b.volume - a.volume;
  });

  if (state.ibmAreaTab === "primary") {
    const { minArea = 0, minVolume = 0 } = state.ibmPrimaryFilters || {};
    finalZones = (state.ibmEdgePreview?.areas || state.ibmPrimaryRecord?.zones || []).filter(zone =>
      zone.area >= minArea && zone.volume >= minVolume
    );
    finalZones.sort((a, b) => b.volume - a.volume);
  }
  state.ibmDetectedZones = finalZones;

  if (state.selectedIbmZone) {
    const id = state.selectedIbmZone.id;
    const leader = state.ibmEdgePreview?.leaders?.get(id) || id;
    const selected = finalZones.find(zone => zone.id === leader);
    if (selected) state.selectedIbmZone = selected;
    else clearIbmZoneInspection();
  }

  updateIbmZonesSvg();
  if (typeof window.renderIbmZonesList === "function") {
    window.renderIbmZonesList();
  }

  return finalZones;
}

/**
 * Renders interactive SVG vector boundaries and collision-free badges for all visible zones.
 * Forwards wheel events to the WebGL canvas so OrbitControls zoom works over SVG hit targets.
 */
export function updateIbmZonesSvg() {
  const svg = document.getElementById("ibmZonesSvg");
  if (!svg) return;

  const zones = state.ibmDetectedZones;
  const isVisible = state.isIbmZonesVisible !== false;

  if (!isVisible || !zones || zones.length === 0) {
    svg.style.display = "none";
    svg.innerHTML = "";
    return;
  }

  svg.style.display = "block";
  const canvas = state.instance?.domElement;
  if (!canvas) return;

  const cachedRect = canvas.getBoundingClientRect();
  const filter = state.ibmZoneFilter || "all"; // "all" | "cut" | "fill"
  const selectedId = state.selectedIbmZone?.id || null;
  const volumeOutlineId = state.ibmCurrentVolumeOutlineId || selectedId;

  let svgHtml = "";
  let badgesHtml = "";
  const badgeCandidates = [];

  for (let zIdx = 0; zIdx < zones.length; zIdx++) {
    const zone = zones[zIdx];
    const preview = state.ibmAreaTab === "primary" && state.ibmEdgePreview;
    if (state.ibmAreaTab !== "primary" && filter === "cut" && zone.type !== "cut") continue;
    if (state.ibmAreaTab !== "primary" && filter === "fill" && zone.type !== "fill") continue;

    // Cache or calculate draped 3D points for outer ring and inner holes
    if (!zone.draped3DPoints) {
      zone.draped3DPoints = getDrapedPolygon3DPoints(zone.points, true);
    }
    if (!zone.draped3DHoles && zone.holes && zone.holes.length > 0) {
      zone.draped3DHoles = zone.holes.map(hole => getDrapedPolygon3DPoints(hole, true));
    }

    let minSX = Infinity, maxSX = -Infinity, minSY = Infinity, maxSY = -Infinity;

    /** Projects a draped 3D ring to an SVG path, skipping vertices behind the camera (z >= 2.0). */
    const projectRingToPath = (ring3D, trackCenter = false) => {
      let cmd = "";
      let count = 0;
      for (let p = 0; p < ring3D.length; p++) {
        const sp = projectToScreen(ring3D[p], cachedRect);
        if (!sp.isBehind && sp.z < 2.0) {
          cmd += (count === 0 ? `M ${sp.x.toFixed(1)},${sp.y.toFixed(1)}` : ` L ${sp.x.toFixed(1)},${sp.y.toFixed(1)}`);
          if (trackCenter) {
            sumScreenX += sp.x;
            sumScreenY += sp.y;
            if (sp.x < minSX) minSX = sp.x;
            if (sp.x > maxSX) maxSX = sp.x;
            if (sp.y < minSY) minSY = sp.y;
            if (sp.y > maxSY) maxSY = sp.y;
            visiblePointsCount++;
            isFullyBehind = false;
          }
          count++;
        }
      }
      return count >= 3 ? `${cmd} Z` : "";
    };

    let isFullyBehind = true;
    let sumScreenX = 0;
    let sumScreenY = 0;
    let visiblePointsCount = 0;

    let pathD = projectRingToPath(zone.draped3DPoints, true);
    if (isFullyBehind || !pathD || visiblePointsCount === 0) continue;

    if (zone.draped3DHoles && zone.draped3DHoles.length > 0) {
      for (let h = 0; h < zone.draped3DHoles.length; h++) {
        const holeCmd = projectRingToPath(zone.draped3DHoles[h], false);
        if (holeCmd) pathD += ` ${holeCmd}`;
      }
    }

    // Centroid computed directly from visible screen points and clamped so badge stays visible in view
    const screenCenterX = Math.max(35, Math.min(cachedRect.width - 35, sumScreenX / visiblePointsCount));
    const screenCenterY = Math.max(20, Math.min(cachedRect.height - 20, sumScreenY / visiblePointsCount));
    const polyScreenSpan = Math.max(maxSX - minSX, maxSY - minSY);

    const isSelected = selectedId === zone.id || zone.checked;
    const isCut = zone.type === "cut";
    const isIsolatedDimmed = Boolean(state.ibmZoneIsolateSelected && selectedId && !isSelected);

    // Polygon Color Theme on natural satellite terrain:
    // Cut (Stockpiles/Dumps) -> Glowing Vibrant Neon Purple
    // Fill (Pit Voids/Benches) -> Glowing Vibrant Neon Crimson
    const strokeColor = isCut
      ? (isSelected ? "#d8b4fe" : "#a855f7")
      : (isSelected ? "#fca5a5" : "#ef4444");

    const fillColor = isCut
      ? (isSelected ? "rgba(168, 85, 247, 0.45)" : "rgba(168, 85, 247, 0.20)")
      : (isSelected ? "rgba(239, 68, 68, 0.45)" : "rgba(239, 68, 68, 0.20)");

    const strokeWidth = isSelected ? "3.4" : "2.2";
    const filterEffect = isSelected ? `filter="url(#neonGlow_${isCut ? 'purple' : 'red'})"` : "";
    const pulseClass = isSelected ? `class="ibm-zone-selected-pulse"` : "";
    const polyOpacity = isIsolatedDimmed ? "0.16" : "1.0";

    if (state.ibmAreaTab === "primary" && !preview && volumeOutlineId === zone.id) {
      const current = zone.currentVolume;
      if (current?.boundaryMethod === currentBoundaryMethod && !current.previousFootprint) {
        const rings = [current.points, ...current.holes];
        const path = rings.map(ring => projectRingToPath(getDrapedPolygon3DPoints(ring, true))).join(" ");
        if (current.addedArea > 0) {
          const basePath = [zone.points, ...(zone.holes || [])]
            .map(ring => projectRingToPath(getDrapedPolygon3DPoints(ring, true))).join(" ");
          badgesHtml += `<path d="${path} ${basePath}" fill="#53defa" fill-opacity=".32" fill-rule="evenodd" pointer-events="none"/>`;
        }
        badgesHtml += `<path d="${path}" fill="none" stroke="#53defa" stroke-width="3" fill-rule="evenodd" pointer-events="none"/>`;
      }
    }

    if (preview && preview.refinedIds?.has(zone.id)) {
      for (const source of zone.sourceAreas || [zone]) {
        for (const patch of preview.reviews.get(source.id)?.patches || []) {
          if (patch.included) continue;
          const geometry = patch.geometry;
          patch.drapedRings ??= [geometry.points, ...geometry.holes].map(ring => getDrapedPolygon3DPoints(ring, true));
          const path = patch.drapedRings.map(ring => projectRingToPath(ring)).join(" ");
          badgesHtml += `<path d="${path}" fill="#ffbd43" fill-opacity=".46" stroke="#ffb52d" stroke-width="2" fill-rule="evenodd" pointer-events="none"/>`;
        }
        const rings = [source.corePoints || source.points, ...(source.coreHoles || source.holes || [])];
        const corePath = rings.map(ring => projectRingToPath(getDrapedPolygon3DPoints(ring, true))).join(" ");
        badgesHtml += `<path d="${corePath}" fill="none" stroke="white" stroke-width="2" stroke-dasharray="5 4" pointer-events="none"/>`;
      }
    }
    svgHtml += `
      <path
        ${pulseClass}
        data-zone-id="${zone.id}"
        d="${pathD}"
        fill="${fillColor}"
        fill-rule="evenodd"
        stroke="${strokeColor}"
        stroke-width="${strokeWidth}"
        stroke-linejoin="round"
        opacity="${polyOpacity}"
        ${filterEffect}
        style="cursor: pointer; pointer-events: auto; transition: opacity 0.2s ease;"
      />
    `;

    // Skip badges on tiny screen specks when zoomed far out (unless selected)
    if (!isSelected && polyScreenSpan < 22) continue;

    // Collect badge candidate for collision-aware placement
    /** Formats a volume in cubic meters into a compact badge string (M, k, or integer). */
    const fmtCompactVol = (v) => {
      if (v >= 1000000) return `${(v / 1000000).toFixed(1)}M`;
      if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
      return `${Math.round(v)}`;
    };

    const shortLabel = zone.customName
      ? (zone.customName.length > 16 ? zone.customName.slice(0, 15) + "…" : zone.customName)
      : `#${String(zone.zoneIndex).padStart(2, "0")} ${isCut ? "CUT" : "FILL"}`;

    const badgeText = state.ibmZoneBadgeMode === "compact"
      ? shortLabel
      : `${shortLabel} • ${fmtCompactVol(zone.volume)} m³`;

    const rectW = Math.max(56, Math.round(badgeText.length * 5.3 + 16));

    badgeCandidates.push({
      zone,
      screenCenterX,
      screenCenterY,
      isSelected,
      isCut,
      isIsolatedDimmed,
      badgeText,
      rectW,
      priority: isSelected ? Infinity : (zone.volume || 0)
    });
  }

  // Smart Collision-Detection (Zero Overlap): place highest-priority badges first
  badgeCandidates.sort((a, b) => b.priority - a.priority);
  const placedRects = [];
  const COLLISION_PAD = 5;

  for (let i = 0; i < badgeCandidates.length; i++) {
    const c = badgeCandidates[i];
    const halfW = c.rectW / 2 + COLLISION_PAD;
    const halfH = 9.5 + COLLISION_PAD;
    const box = {
      x1: c.screenCenterX - halfW,
      y1: c.screenCenterY - halfH,
      x2: c.screenCenterX + halfW,
      y2: c.screenCenterY + halfH
    };

    let overlaps = false;
    if (!c.isSelected) {
      for (let r = 0; r < placedRects.length; r++) {
        const pr = placedRects[r];
        if (!(box.x2 < pr.x1 || box.x1 > pr.x2 || box.y2 < pr.y1 || box.y1 > pr.y2)) {
          overlaps = true;
          break;
        }
      }
    }

    if (overlaps) continue;
    placedRects.push(box);

    const badgeBg = c.isCut ? "#7c3aed" : "#dc2626";
    const badgeBorder = c.isSelected ? "#ffffff" : "rgba(255, 255, 255, 0.9)";
    const badgeScale = c.isSelected ? "1.12" : "1.0";
    const badgeOpacity = c.isIsolatedDimmed ? "0.25" : "0.96";
    const rectHalfW = (c.rectW / 2).toFixed(1);

    badgesHtml += `
      <g class="ibm-zone-badge" data-zone-id="${c.zone.id}" transform="translate(${c.screenCenterX.toFixed(1)}, ${c.screenCenterY.toFixed(1)}) scale(${badgeScale})" opacity="${badgeOpacity}" style="cursor: pointer; pointer-events: auto; transition: opacity 0.2s ease;">
        <rect x="-${rectHalfW}" y="-9.5" width="${c.rectW}" height="19" rx="9.5" fill="${badgeBg}" stroke="${badgeBorder}" stroke-width="${c.isSelected ? '2.0' : '1.3'}" filter="drop-shadow(0 2px 4px rgba(0,0,0,0.5))" />
        <text x="0" y="3.2" fill="#ffffff" font-size="8.5" font-weight="800" font-family="system-ui, -apple-system, sans-serif" text-anchor="middle">${escapeXml(c.badgeText)}</text>
      </g>
    `;
  }

  // Prepend SVG Glow Filters
  const defsHtml = `
    <defs>
      <filter id="neonGlow_purple" x="-20%" y="-20%" width="140%" height="140%">
        <feGaussianBlur stdDeviation="3.5" result="blur" />
        <feComposite in="SourceGraphic" in2="blur" operator="over" />
      </filter>
      <filter id="neonGlow_red" x="-20%" y="-20%" width="140%" height="140%">
        <feGaussianBlur stdDeviation="3.5" result="blur" />
        <feComposite in="SourceGraphic" in2="blur" operator="over" />
      </filter>
    </defs>
  `;

  svg.innerHTML = defsHtml + svgHtml + badgesHtml;

  const hoverTooltip = document.getElementById("ibmZoneHoverTooltip");
  /** Populates and positions the clamped floating hover tooltip for a zone. */
  const showHoverTooltip = (e, zone) => {
    if (!hoverTooltip || !zone) return;
    const isCut = zone.type === "cut";
    const accent = isCut ? "#a855f7" : "#ef4444";
    const sign = isCut ? "+" : "-";
    hoverTooltip.style.borderColor = isCut ? "rgba(168, 85, 247, 0.6)" : "rgba(239, 68, 68, 0.6)";
    hoverTooltip.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:4px;">
        <strong style="font-size:11.5px; color:#fff;">${escapeXml(zone.title)}</strong>
        <span style="font-size:8.5px; font-weight:800; background:${accent}; color:#fff; padding:1px 5px; border-radius:4px;">${zone.type.toUpperCase()}</span>
      </div>
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:4px 10px; font-size:10.5px; color:#cbd5e1;">
        <span>Volume: <strong style="color:${accent};">${sign}${Number(zone.volume).toLocaleString("en-US", { maximumFractionDigits: 0 })} m³</strong></span>
        <span>Area: <strong style="color:#f8fafc;">${Number(zone.area).toLocaleString("en-US", { maximumFractionDigits: 0 })} m²</strong></span>
        <span>Max Height: <strong style="color:#f8fafc;">${sign}${zone.maxRelief.toFixed(2)} m</strong></span>
        <span>Mean ΔZ: <strong style="color:#f8fafc;">${sign}${zone.meanRelief.toFixed(2)} m</strong></span>
      </div>
    `;
    hoverTooltip.classList.remove("hidden");
    hoverTooltip.style.left = `${Math.min(window.innerWidth - 230, e.clientX + 14)}px`;
    hoverTooltip.style.top = `${Math.min(window.innerHeight - 100, e.clientY + 14)}px`;
  };

  /** Hides the floating zone hover tooltip. */
  const hideHoverTooltip = () => {
    if (hoverTooltip) hoverTooltip.classList.add("hidden");
  };

  // Attach click and hover listeners to path and badge elements
  // SVG hit targets are outside the canvas that receives OrbitControls wheel events.
  svg.onwheel = e => {
    e.preventDefault();
    canvas.dispatchEvent(new WheelEvent("wheel", e));
  };
  const clickableElements = svg.querySelectorAll("path[data-zone-id], g.ibm-zone-badge[data-zone-id]");
  clickableElements.forEach(el => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      hideHoverTooltip();
      const zId = el.getAttribute("data-zone-id");
      const clickedZone = zones.find(z => z.id === zId);
      if (clickedZone) {
        handleIbmZoneClick(clickedZone, e);
      }
    });

    el.addEventListener("mouseenter", (e) => {
      const zId = el.getAttribute("data-zone-id");
      const hoveredZone = zones.find(z => z.id === zId);
      if (zId !== selectedId) {
        const poly = svg.querySelector(`path[data-zone-id="${zId}"]`);
        if (poly) poly.setAttribute("stroke-width", "3.0");
      }
      showHoverTooltip(e, hoveredZone);
    });

    el.addEventListener("mousemove", (e) => {
      const zId = el.getAttribute("data-zone-id");
      const hoveredZone = zones.find(z => z.id === zId);
      showHoverTooltip(e, hoveredZone);
    });

    el.addEventListener("mouseleave", () => {
      const zId = el.getAttribute("data-zone-id");
      if (zId !== selectedId) {
        const poly = svg.querySelector(`path[data-zone-id="${zId}"]`);
        if (poly) poly.setAttribute("stroke-width", "2.2");
      }
      hideHoverTooltip();
    });
  });
}

/**
 * Smoothly flies the 3D camera top-down onto a Cut/Fill zone, offsetting for the right panel inset.
 * @param {Object} zone - The target zone object.
 */
export function flyToIbmZone(zone) {
  if (!zone || !zone.centroid || !zone.points?.length) return;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < zone.points.length; i++) {
    const p = zone.points[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const areaPanel = document.getElementById("ibmAreaPanel");
  const rightInset = areaPanel?.offsetWidth ? window.innerWidth - areaPanel.getBoundingClientRect().left : 0;
  const span = Math.max(maxX - minX, maxY - minY, 20) * 1.25;
  setCameraTopDown((minX + maxX) / 2, (minY + maxY) / 2, span, true, rightInset);
}

/**
 * Renames a detected or primary zone and syncs across badges, sidebar list, Info Panel, and exports.
 * @param {string} zoneId - ID of the zone to rename.
 * @param {string} newTitle - New display title for the zone.
 */
export function renameIbmZone(zoneId, newTitle) {
  const clean = (newTitle || "").trim();
  if (!clean) return;
  const all = [...(state.ibmPrimaryRecord?.zones || []), ...(state.ibmAllDetectedZones?.all || [])];
  const target = all.find(z => z.id === zoneId);
  if (!target) return;

  target.title = clean;
  target.customName = clean;

  if (state.selectedIbmZone?.id === zoneId) {
    state.selectedIbmZone.title = clean;
    state.selectedIbmZone.customName = clean;
  }

  updateIbmZonesSvg();
  if (typeof window.renderIbmZonesList === "function") window.renderIbmZonesList();
  const titleEl = document.getElementById("ibmZoneInfoTitle");
  if (titleEl) titleEl.textContent = clean;
  if (target.primary) savePrimaryAreas();
  setLiveGuidance("✏️", `Renamed zone to "${clean}"`);
}

/**
 * Clears the active zone selection and hides the unified info panel if showing an IBM_ZONE.
 */
function clearIbmZoneInspection() {
  state.selectedIbmZone = null;
  state.ibmCurrentVolumeOutlineId = null;
  if (state.activeInfoTool === "IBM_ZONE") {
    document.getElementById("unifiedInfoPanel")?.classList.add("hidden");
    state.activeInfoTool = null;
    state.activeToolSaveData = null;
  }
}

/**
 * Handles clicks on a zone polygon or badge: Ctrl/Cmd-click multi-selects detected zones;
 * regular click toggles selection and flies the camera to the zone.
 * @param {Object} zone - Clicked zone object.
 * @param {MouseEvent} event - Triggering click event.
 */
export function handleIbmZoneClick(zone, event) {
  if (event.ctrlKey || event.metaKey) {
    if (state.ibmAreaTab !== "primary") {
      event.preventDefault?.();
      state.ibmPromotionMessage = "";
      zone.checked = !zone.checked;
      updateIbmZonesSvg();
      window.renderIbmZonesList?.(true, zone.id);
    }
    return;
  }
  if (state.selectedIbmZone?.id === zone.id) {
    clearIbmZoneInspection();
    updateIbmZonesSvg();
    window.renderIbmZonesList?.();
    return;
  }
  selectIbmZone(zone, true);
}

/**
 * Selects a zone, refreshes the SVG overlay and sidebar list, and optionally flies the camera to it.
 * @param {Object} zone - Zone object to select.
 * @param {boolean} [shouldFly=false] - Whether to animate the camera top-down onto the zone.
 */
export function selectIbmZone(zone, shouldFly = false) {
  if (!zone) return;
  state.selectedIbmZone = zone;
  state.ibmCurrentVolumeOutlineId = null;
  updateIbmZonesSvg();
  window.renderIbmZonesList?.(true);
  if (shouldFly) flyToIbmZone(zone);
}

/**
 * Converts an EPSG:3395 ring to a closed WGS84 EPSG:4326 KML coordinates string.
 */
function ringToKmlCoords(ring) {
  const wgsCoords = [];
  for (let i = 0; i < ring.length; i++) {
    try {
      const [lon, lat] = proj4("EPSG:3395", "EPSG:4326", [ring[i].x, ring[i].y]);
      wgsCoords.push(`${lon.toFixed(7)},${lat.toFixed(7)},0`);
    } catch (err) {}
  }
  if (wgsCoords.length > 0 && wgsCoords[0] !== wgsCoords[wgsCoords.length - 1]) {
    wgsCoords.push(wgsCoords[0]);
  }
  return wgsCoords.join(" ");
}

/**
 * Escapes XML special characters for safe KML embedding.
 */
function escapeXml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Builds a KML <Placemark> string for a single zone (including any inner holes).
 */
function buildZoneKmlPlacemark(zone) {
  const coordsString = ringToKmlCoords(zone.points || []);
  if (!coordsString) return "";

  const holesXml = (zone.holes || [])
    .map(hole => {
      const hStr = ringToKmlCoords(hole);
      return hStr
        ? `<innerBoundaryIs><LinearRing><coordinates>${hStr}</coordinates></LinearRing></innerBoundaryIs>`
        : "";
    })
    .join("");

  const styleId = zone.type === "cut" ? "#cutZoneStyle" : "#fillZoneStyle";
  return `
    <Placemark>
      <name>${escapeXml(zone.title)}</name>
      <description>Volume: ${Number(zone.volume).toFixed(2)} m³ | Area: ${Number(zone.area).toFixed(2)} m² | Max Relief: ${Number(zone.maxRelief).toFixed(2)} m</description>
      <styleUrl>${styleId}</styleUrl>
      <ExtendedData>
        <Data name="Zone_ID"><value>${escapeXml(zone.id)}</value></Data>
        <Data name="Category"><value>${escapeXml(zone.categoryLabel)}</value></Data>
        <Data name="Type"><value>${zone.type.toUpperCase()}</value></Data>
        <Data name="Volume_m3"><value>${Number(zone.volume).toFixed(2)}</value></Data>
        <Data name="Net_Volume_m3"><value>${Number(zone.netVolume).toFixed(2)}</value></Data>
        <Data name="Area_m2"><value>${Number(zone.area).toFixed(2)}</value></Data>
        <Data name="Max_Relief_m"><value>${Number(zone.maxRelief).toFixed(2)}</value></Data>
        <Data name="Current_Survey"><value>${escapeXml(zone.currentSurvey)}</value></Data>
        <Data name="Previous_Survey"><value>${escapeXml(zone.pastSurvey)}</value></Data>
      </ExtendedData>
      <Polygon>
        <extrude>1</extrude>
        <altitudeMode>clampToGround</altitudeMode>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>${coordsString}</coordinates>
          </LinearRing>
        </outerBoundaryIs>
        ${holesXml}
      </Polygon>
    </Placemark>`;
}

/**
 * Triggers a browser download for a generated KML document and revokes the temporary blob URL.
 */
function triggerKmlDownload(kmlContent, fileName) {
  const blob = new Blob([kmlContent], { type: "application/vnd.google-earth.kml+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const KML_SHARED_STYLES = `
    <Style id="cutZoneStyle">
      <LineStyle><color>ffea195e</color><width>2.5</width></LineStyle>
      <PolyStyle><color>40ea195e</color></PolyStyle>
    </Style>
    <Style id="fillZoneStyle">
      <LineStyle><color>ff2626dc</color><width>2.5</width></LineStyle>
      <PolyStyle><color>402626dc</color></PolyStyle>
    </Style>`;

/**
 * Generates and triggers browser download of a KML file for a single zone.
 * @param {Object} zone - Zone object with geographic points and volume metrics.
 */
export function exportZoneToKml(zone) {
  if (!zone || !zone.points || zone.points.length === 0) return;
  const placemark = buildZoneKmlPlacemark(zone);
  if (!placemark) return;

  const kmlContent = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escapeXml(zone.title)}</name>
    ${KML_SHARED_STYLES}
    ${placemark}
  </Document>
</kml>`;

  const safeTitle = (zone.title || "Zone").replace(/[^a-zA-Z0-9_-]/g, "_");
  triggerKmlDownload(kmlContent, `${safeTitle}_Volume_${Math.round(zone.volume)}m3.kml`);
}

/**
 * Exports all visible Cut & Fill zones into a layered Google Earth KML grouped by Cut and Fill folders.
 * @param {Array<Object>|null} [zones=null] - Zones to export, defaulting to state.ibmDetectedZones.
 */
export function exportAllZonesToKml(zones = null) {
  const list = zones || state.ibmDetectedZones || [];
  if (list.length === 0) return;

  const cutPlacemarks = list.filter(z => z.type === "cut").map(buildZoneKmlPlacemark).join("\n");
  const fillPlacemarks = list.filter(z => z.type === "fill").map(buildZoneKmlPlacemark).join("\n");

  const kmlContent = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Detected Cut &amp; Fill Mining Zones (${list.length})</name>
    ${KML_SHARED_STYLES}
    <Folder>
      <name>Cut Zones (Stockpiles / Dumps)</name>
      ${cutPlacemarks}
    </Folder>
    <Folder>
      <name>Fill Zones (Pit Benches / Voids)</name>
      ${fillPlacemarks}
    </Folder>
  </Document>
</kml>`;

  triggerKmlDownload(kmlContent, `All_Mining_Zones_${list.length}Zones.kml`);
}

/**
 * Triggers dedicated single-zone PDF certificate generation.
 * @param {Object} zone - The zone object.
 */
export function exportZoneToPdf(zone) {
  if (!zone) return;
  generateSingleZonePDFReport(zone);
}

/**
 * Triggers Master Multi-Zone Audit PDF generation for all visible zones.
 * @param {Array<Object>|null} [zones=null] - Zones to include, defaulting to state.ibmDetectedZones.
 */
export function exportAllZonesToPdf(zones = null) {
  const list = zones || state.ibmDetectedZones || [];
  if (list.length === 0) return;
  generateAllZonesSummaryPDFReport(list);
}
