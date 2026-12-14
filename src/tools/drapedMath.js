// src/tools/drapedMath.js
// High-precision terrain-draping and interpolation math for 3D polylines and polygons

import { Vector3 } from "three";
import { state } from "../core/state.js";

/**
 * Generates terrain-clamped (draped) 3D points along a polyline or polygon perimeter.
 * Caps segment sampling to every ~2 m (1–25 steps/edge) to preserve 60 fps responsiveness.
 * @param {Array<Object>} rawPoints - Input vertices (`{ coord }`, `{ point }`, or `{ x, y, z }`).
 * @param {boolean} [isClosed=true] - Whether to close the ring back to the first vertex.
 * @returns {Array<Vector3>} Terrain-draped 3D points along the path.
 */
export function getDrapedPolygon3DPoints(rawPoints, isClosed = true) {
  if (!rawPoints || rawPoints.length === 0) return [];
  const map = state.map;
  if (rawPoints.length === 1) {
    const p0 = rawPoints[0];
    const px = p0.coord ? p0.coord.x : p0.point ? p0.point.x : p0.x;
    const py = p0.coord ? p0.coord.y : p0.point ? p0.point.y : p0.y;
    let pz = p0.coord ? (p0.coord.z || 0) : p0.point ? (p0.point.z || 0) : (p0.z || 0);
    if (map && typeof map.getElevationFast === "function") {
      const sample = map.getElevationFast(px, py);
      if (sample && sample.elevation !== undefined && !isNaN(sample.elevation)) {
        pz = sample.elevation;
      }
    }
    return [new Vector3(px, py, pz)];
  }

  const count = rawPoints.length;
  const numEdges = isClosed ? count : count - 1;
  const draped = [];

  for (let i = 0; i < numEdges; i++) {
    const p1 = rawPoints[i];
    const p2 = rawPoints[(i + 1) % count];

    const x1 = p1.coord ? p1.coord.x : p1.point ? p1.point.x : p1.x;
    const y1 = p1.coord ? p1.coord.y : p1.point ? p1.point.y : p1.y;
    const z1 = p1.coord ? (p1.coord.z || 0) : p1.point ? (p1.point.z || 0) : (p1.z || 0);

    const x2 = p2.coord ? p2.coord.x : p2.point ? p2.point.x : p2.x;
    const y2 = p2.coord ? p2.coord.y : p2.point ? p2.point.y : p2.y;
    const z2 = p2.coord ? (p2.coord.z || 0) : p2.point ? (p2.point.z || 0) : (p2.z || 0);

    const segDist = Math.hypot(x2 - x1, y2 - y1);
    // Sample every ~2 meters, capped between 1 and 25 steps per edge for optimal 60fps performance
    const steps = Math.max(1, Math.min(25, Math.ceil(segDist / 2.0)));

    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const x = x1 + t * (x2 - x1);
      const y = y1 + t * (y2 - y1);

      let z = z1 + t * (z2 - z1);
      if (map && typeof map.getElevationFast === "function") {
        const sample = map.getElevationFast(x, y);
        if (sample && sample.elevation !== undefined && !isNaN(sample.elevation)) {
          z = sample.elevation;
        }
      }
      draped.push(new Vector3(x, y, z));
    }
  }

  // Add the final point for unclosed lines or to perfectly close the ring
  const lastP = isClosed ? rawPoints[0] : rawPoints[count - 1];
  const lx = lastP.coord ? lastP.coord.x : lastP.point ? lastP.point.x : lastP.x;
  const ly = lastP.coord ? lastP.coord.y : lastP.point ? lastP.point.y : lastP.y;
  let lz = lastP.coord ? (lastP.coord.z || 0) : lastP.point ? (lastP.point.z || 0) : (lastP.z || 0);
  if (map && typeof map.getElevationFast === "function") {
    const sample = map.getElevationFast(lx, ly);
    if (sample && sample.elevation !== undefined && !isNaN(sample.elevation)) {
      lz = sample.elevation;
    }
  }
  draped.push(new Vector3(lx, ly, lz));

  return draped;
}

/**
 * Reconstructs draped 3D points between two endpoints from a sampled elevation array.
 * Adds a +0.35 m Z offset so the rendered profile line clears the terrain mesh without z-fighting.
 * @param {{ x: number, y: number, z?: number }} startPt - Profile start coordinate.
 * @param {{ x: number, y: number, z?: number }} endPt - Profile end coordinate.
 * @param {Array<number>} elevationsArray - Sampled elevation values ordered from start to end.
 * @returns {Array<Vector3>} Interpolated 3D points ready for rendering.
 */
export function buildProfile3DPointsFromElevations(startPt, endPt, elevationsArray) {
  if (!startPt || !endPt || !elevationsArray || elevationsArray.length < 2) return [];
  const count = elevationsArray.length;
  const pts = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const x = startPt.x + t * (endPt.x - startPt.x);
    const y = startPt.y + t * (endPt.y - startPt.y);
    const rawZ = Number(elevationsArray[i]);
    const fallbackZ = (startPt.z || 0) + t * ((endPt.z || 0) - (startPt.z || 0));
    const z = (!isNaN(rawZ) && typeof rawZ === "number") ? rawZ : fallbackZ;
    pts.push(new Vector3(x, y, z + 0.35));
  }
  return pts;
}

/**
 * Serializes 2D coordinate pairs into an SVG `points` attribute string.
 * @param {Array<[number, number]>} points - Array of `[x, y]` screen coordinates.
 * @returns {string} Space-separated `"x,y"` pairs.
 */
export function pointsToString(points) {
  return points.map(([x, y]) => `${x},${y}`).join(" ");
}
