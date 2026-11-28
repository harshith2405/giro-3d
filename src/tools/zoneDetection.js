// src/tools/zoneDetection.js
// Autonomous Spatial Cut & Fill Zone Extraction, Interactive SVG Vector Overlays, KML & PDF Exporters

import { Vector3 } from "three";
import proj4 from "proj4";
import { state, setLiveGuidance } from "../core/state.js";
import { projectToScreen, setCameraTopDown } from "../core/camera.js";
import { getDrapedPolygon3DPoints } from "./drapedMath.js";
import { showUnifiedInfoPanel } from "../ui/infoPanel.js";
import { generateSingleZonePDFReport, generateAllZonesSummaryPDFReport } from "../services/miningReport.js";

/**
 * Standard Douglas-Peucker Polyline Simplification Algorithm
 * Simplifies a closed/open polygon ring to eliminate raster staircases.
 */
function simplifyDouglasPeucker(points, tolerance) {
  if (points.length <= 3) return points;

  function getSqDist(p1, p2) {
    const dx = p1.x - p2.x;
    const dy = p1.y - p2.y;
    return dx * dx + dy * dy;
  }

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
 * Splits a huge connected cluster (> 20,000 m²) into distinct operational zones along
 * elevation valleys using Seeded Watershed from prominent heatmap peaks.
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

  // Helper: linear interpolation along grid edge where v1 * v2 <= 0
  const interp = (v1, v2) => {
    const denom = v1 - v2;
    if (Math.abs(denom) < 1e-6) return 0.5;
    return Math.max(0.05, Math.min(0.95, v1 / denom));
  };

  // Quantize edge endpoints to 1/1000 pixel to chain segments reliably
  const keyOf = (c, r) => `${Math.round(c * 1000)},${Math.round(r * 1000)}`;
  const adj = new Map();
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
 * Connected Component Labeling, Watershed Splitting & Marching Squares Extraction:
 * Identifies all Cut (stockpiles/dumps) and Fill (pit voids) zones from the difference raster,
 * splits huge merged regions by heatmap peaks, and extracts smooth sub-pixel contours.
 * 
 * @param {Object} diffHeatmapData - The cached difference raster data.
 * @param {Object} options - Config options: { threshold, minArea, minVolume }
 * @returns {Array<Object>} List of detected zone objects sorted by volume.
 */
export function detectCutFillZones(diffHeatmapData = null, options = {}) {
  const data = diffHeatmapData || state.cachedDiffHeatmapData;
  if (!data || !data.diffs || !data.validMask) return [];

  const { width: W, height: H, bbox, diffs, validMask, pastSurveyKey } = data;
  const threshold = Math.max(0.1, options.threshold != null ? options.threshold : (state.ibmZoneThreshold != null ? state.ibmZoneThreshold : 1.5));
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

        if (sumVol < minVolume) continue;

        const loops = extractContoursMarchingSquares(subIndices, smoothDiffs, W, H, threshold);
        if (loops.length === 0) continue;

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

        // Keep meaningful inner holes (>= 300 m²) so untouched islands stay unshaded
        const holeLoops = loops.slice(1).filter(l => loopArea(l) * pixelArea >= 300);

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
        if (simplifiedGeoPoints.length < 4) continue;

        const holes = holeLoops
          .map(toGeoRing)
          .filter(h => h.length >= 4);

        const centroid = {
          x: sumX / subIndices.length,
          y: sumY / subIndices.length
        };

        rawZones.push({
          type,
          volume: sumVol,
          netVolume: type === "cut" ? sumVol : -sumVol,
          area: clusterArea,
          pixelCount: subIndices.length,
          maxRelief,
          meanRelief: sumVol / clusterArea,
          points: simplifiedGeoPoints,
          holes,
          centroid,
          currentSurvey: state.activeProject?.displayName || "October 2026",
          pastSurvey: data.pastSurveyName || pastSurveyKey || "Previous Survey"
        });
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
 * Applies active preset and threshold filters to detected Cut & Fill zones.
 * Updates state.ibmDetectedZones without needing to re-cluster the raster.
 */
export function applyIbmZoneFilters() {
  const store = state.ibmAllDetectedZones;
  if (!store || !store.all) {
    state.ibmDetectedZones = [];
    updateIbmZonesSvg();
    if (typeof window.renderIbmZonesList === "function") window.renderIbmZonesList();
    return [];
  }

  const typeFilter = state.ibmZoneFilter || "all"; // "all" | "cut" | "fill"
  const preset = state.ibmZonePreset || "1000m"; // "top5" | "top10" | "1000m" | "2500m" | "all" | "custom"
  const minArea = state.ibmMinAreaFilter || 1000;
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

  state.ibmDetectedZones = finalZones;

  if (state.selectedIbmZone && !finalZones.some(z => z.id === state.selectedIbmZone.id)) {
    state.selectedIbmZone = null;
  }

  updateIbmZonesSvg();
  if (typeof window.renderIbmZonesList === "function") {
    window.renderIbmZonesList();
  }

  return finalZones;
}

/**
 * Renders interactive SVG vector boundaries on the 3D map for all detected zones.
 * Polygons automatically reproject with camera rotation, pan, and zoom.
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

  let svgHtml = "";
  let badgesHtml = "";
  const badgeCandidates = [];

  for (let zIdx = 0; zIdx < zones.length; zIdx++) {
    const zone = zones[zIdx];
    if (filter === "cut" && zone.type !== "cut") continue;
    if (filter === "fill" && zone.type !== "fill") continue;

    // Cache or calculate draped 3D points for outer ring and inner holes
    if (!zone.draped3DPoints) {
      zone.draped3DPoints = getDrapedPolygon3DPoints(zone.points, true);
    }
    if (!zone.draped3DHoles && zone.holes && zone.holes.length > 0) {
      zone.draped3DHoles = zone.holes.map(hole => getDrapedPolygon3DPoints(hole, true));
    }

    let minSX = Infinity, maxSX = -Infinity, minSY = Infinity, maxSY = -Infinity;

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

    const isSelected = selectedId === zone.id;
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
        <text x="0" y="3.2" fill="#ffffff" font-size="8.5" font-weight="800" font-family="system-ui, -apple-system, sans-serif" text-anchor="middle">${c.badgeText}</text>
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
  const showHoverTooltip = (e, zone) => {
    if (!hoverTooltip || !zone) return;
    const isCut = zone.type === "cut";
    const accent = isCut ? "#a855f7" : "#ef4444";
    const sign = isCut ? "+" : "-";
    hoverTooltip.style.borderColor = isCut ? "rgba(168, 85, 247, 0.6)" : "rgba(239, 68, 68, 0.6)";
    hoverTooltip.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:4px;">
        <strong style="font-size:11.5px; color:#fff;">${zone.title}</strong>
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

  const hideHoverTooltip = () => {
    if (hoverTooltip) hoverTooltip.classList.add("hidden");
  };

  // Attach click and hover listeners to path and badge elements
  const clickableElements = svg.querySelectorAll("path[data-zone-id], g.ibm-zone-badge[data-zone-id]");
  clickableElements.forEach(el => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      hideHoverTooltip();
      const zId = el.getAttribute("data-zone-id");
      const clickedZone = zones.find(z => z.id === zId);
      if (clickedZone) {
        selectIbmZone(clickedZone);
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
 * Smoothly flies the 3D camera top-down onto a specific Cut/Fill zone.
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
  const span = Math.max(maxX - minX, maxY - minY, 120) * 1.45;
  setCameraTopDown(zone.centroid.x, zone.centroid.y, span, true);
}

/**
 * Renames a detected Cut/Fill zone and syncs the name across the map badges,
 * sidebar list, Info Panel, KML, and PDF exports.
 */
export function renameIbmZone(zoneId, newTitle) {
  const clean = (newTitle || "").trim();
  if (!clean) return;
  const all = state.ibmAllDetectedZones?.all || state.ibmDetectedZones || [];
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
  setLiveGuidance("✏️", `Renamed zone to "${clean}"`);
}

/**
 * Selects an individual Cut/Fill zone, highlights it on the 3D map,
 * and displays its complete volumetric breakdown in the unified Info Panel.
 * 
 * @param {Object} zone - The selected zone object.
 */
export function selectIbmZone(zone, shouldFly = false) {
  if (!zone) return;
  state.selectedIbmZone = zone;

  // Refresh SVG polygon highlights
  updateIbmZonesSvg();

  // Highlight corresponding card in the list if present
  document.querySelectorAll(".ibm-zone-card").forEach(c => {
    c.classList.toggle("active", c.getAttribute("data-zone-id") === zone.id);
  });

  if (shouldFly) {
    flyToIbmZone(zone);
  }

  // Open Unified Info Panel with the zone details
  showUnifiedInfoPanel("IBM_ZONE", zone.title, zone);

  // Set top-center live HUD guidance
  setLiveGuidance("🔍", `Inspecting ${zone.title}: ${Number(zone.volume).toLocaleString("en-US", { maximumFractionDigits: 0 })} m³`);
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
 * Generates and triggers browser download of an official GIS KML file for a single zone.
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
 * Exports all currently visible Cut & Fill zones into a single layered Google Earth KML
 * organized into Cut Zones and Fill Zones folders.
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
 */
export function exportAllZonesToPdf(zones = null) {
  const list = zones || state.ibmDetectedZones || [];
  if (list.length === 0) return;
  generateAllZonesSummaryPDFReport(list);
}
