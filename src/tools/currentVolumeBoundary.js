import polygonClipping from "polygon-clipping";

export const currentBoundaryMethod = "smoothed-toe";

/**
 * Compute the arithmetic median of a numeric array without mutating the input.
 */
function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

/**
 * Fit a least-squares plane `z(x, y)` to `[x, y, z]` samples in normalized coordinates.
 * Returns `null` when samples are nearly collinear (`determinant <= 1e-6`) to avoid unstable slopes.
 */
function fitPlane(samples) {
  // Coordinates are normalized to the search window before fitting.
  const average = [0, 0, 0];
  for (const point of samples) {
    for (let i = 0; i < 3; i++) average[i] += point[i] / samples.length;
  }
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0;
  for (const [x, y, z] of samples) {
    const dx = x - average[0], dy = y - average[1], dz = z - average[2];
    xx += dx * dx;
    xy += dx * dy;
    yy += dy * dy;
    xz += dx * dz;
    yz += dy * dz;
  }
  const determinant = xx * yy - xy * xy;
  if (determinant <= 1e-6) return null;
  const slopeX = (yy * xz - xy * yz) / determinant;
  const slopeY = (xx * yz - xy * xz) / determinant;
  return (x, y) => average[2] + slopeX * (x - average[0]) + slopeY * (y - average[1]);
}

/**
 * Compute the signed shoelace area of a polygon ring (sign encodes winding orientation).
 */
function signedArea(ring) {
  if (ring.length < 3) return 0;
  const [ox, oy] = ring[0];
  let twiceArea = 0;
  for (let i = 1; i < ring.length - 1; i++) {
    const [x, y] = ring[i], [nx, ny] = ring[i + 1];
    twiceArea += (x - ox) * (ny - oy) - (y - oy) * (nx - ox);
  }
  return twiceArea / 2;
}

/**
 * Build a local terrain sampler and outlier-filtered ground plane around `ring`.
 * Uses iterative MAD inlier filtering on a perimeter band so pile/cut edges do not skew the ground fit.
 * @param {object} terrain - Raster grid (`width`, `height`, `bbox`, `elevations`, `noData`).
 * @param {Array<[number, number]>} ring - Outer polygon ring in map coordinates.
 * @returns {object|null} Sampler with `elevationAt`, `reliefAt`, `threshold`, `step`, `margin`, or `null`.
 */
function groundModel(terrain, ring) {
  const { width, height, bbox: [left, bottom, right, top], elevations, noData } = terrain;
  const dx = (right - left) / width, dy = (top - bottom) / height;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    minX = Math.min(x, minX);
    maxX = Math.max(x, maxX);
    minY = Math.min(y, minY);
    maxY = Math.max(y, maxY);
  }
  const margin = Math.max(12, 5 * Math.max(dx, dy), Math.min(100, 0.85 * Math.min(maxX - minX, maxY - minY)));
  const x0 = Math.max(0, Math.floor((minX - margin - left) / dx));
  const x1 = Math.min(width - 1, Math.floor((maxX + margin - left) / dx));
  const y0 = Math.max(0, Math.floor((top - maxY - margin) / dy));
  const y1 = Math.min(height - 1, Math.floor((top - minY + margin) / dy));
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  if (w < 3 || h < 3) return null;
  /** Read elevation value at window-local raster coordinates `(x, y)`. */
  const assess = (x, y) => elevations[(y0 + y) * width + x0 + x];
  /** Return whether an elevation sample is finite and distinct from `noData`. */
  const isValid = z => Number.isFinite(z) && z !== noData;
  // Sample a band around the window to estimate the neighbouring ground or rim.
  const band = Math.min(4, Math.max(1, Math.floor(Math.min(w, h) / 12)));
  const step = Math.max(1, Math.ceil(band * 2 * (w + h) / 4000));
  const samples = [];
  /** Record a valid terrain sample in normalized window coordinates for plane fitting. */
  function collect(x, y) {
    const z = assess(x, y);
    if (isValid(z)) samples.push([x / w, y / h, z]);
  }
  for (let offset = 0; offset < band; offset++) {
    for (let x = 0; x < w; x += step) {
      collect(x, offset);
      collect(x, h - 1 - offset);
    }
    for (let y = band; y < h - band; y += step) {
      collect(offset, y);
      collect(w - 1 - offset, y);
    }
  }
  if (samples.length < 12) return null;
  let reference = fitPlane(samples);
  if (!reference) return null;
  for (let i = 0; i < 3; i++) {
    const offsets = samples.map(([x, y, z]) => z - reference(x, y));
    const center = median(offsets);
    const limit = Math.max(0.2, 3 * 1.4826 * median(offsets.map(offset => Math.abs(offset - center))));
    const inliers = samples.filter((_, index) => Math.abs(offsets[index] - center) <= limit);
    if (inliers.length < 12) break;
    const refined = fitPlane(inliers);
    if (!refined) break;
    reference = refined;
  }

  const offsets = samples.map(([x, y, z]) => z - reference(x, y));
  const center = median(offsets);
  const threshold = Math.max(0.25, 2.5 * 1.4826 * median(offsets.map(offset => Math.abs(offset - center))));
  /**
   * Bilinearly interpolate terrain elevation at map `(x, y)`.
   * Returns `NaN` when out of bounds or adjacent to any `noData` cell to prevent edge spikes.
   */
  function elevationAt(x, y) {
    const column = (x - left) / dx - x0 - 0.5;
    const row = (top - y) / dy - y0 - 0.5;
    const c = Math.floor(column), r = Math.floor(row);
    if (c < 0 || r < 0 || c + 1 >= w || r + 1 >= h) return NaN;
    const tl = assess(c, r), tr = assess(c + 1, r);
    const bl = assess(c, r + 1), br = assess(c + 1, r + 1);
    if (![tl, tr, bl, br].every(isValid)) return NaN;
    const fx = column - c, fy = row - r;
    return (tl + (tr - tl) * fx) * (1 - fy) + (bl + (br - bl) * fx) * fy;
  }
  /**
   * Compute median-centered elevation relative to the fitted local ground plane at `(x, y)`.
   */
  function reliefAt(x, y) {
    const c = (x - left) / dx - x0 - 0.5, r = (top - y) / dy - y0 - 0.5;
    return elevationAt(x, y) - reference(c / w, r / h) - center;
  }
  return { elevationAt, reliefAt, threshold, step: Math.min(dx, dy), margin };
}

// A mine-wide or window-wide ground plane can sit above a pile on a lower
// terrace. Locate its toe from the change of slope along the local profile.
/**
 * Detect the slope-break toe distance along a radial elevation profile.
 * Halts early on flat ground so profiles do not walk across a yard into a neighboring feature.
 * @param {number[]} profile - Sign-adjusted heights sampled along an outward normal.
 * @param {number} step - Sample spacing in map units.
 * @returns {number} Distance to the confirmed toe, or `0` if none is supported.
 */
function localToe(profile, step) {
  const toeConfirmationSamples = 4;
  if (profile.length < toeConfirmationSamples + 2) return 0;
  const smooth = profile.map((value, i) => i === 0 || i === profile.length - 1
    ? value : median([profile[i - 1], value, profile[i + 1]]));
  const minDrop = Math.max(0.45, step * 0.10);
  let peak = smooth[0], steepest = 0;
  for (let i = 1; i + toeConfirmationSamples < smooth.length; i++) {
    const drop = smooth[i - 1] - smooth[i];
    // Do not walk across a flat yard to start tracing a second feature.
    if (i >= 3 && steepest < minDrop / 4 && peak - smooth[i] < minDrop) return 0;
    if (peak - smooth[i - 1] < minDrop) peak = Math.max(peak, smooth[i]);
    steepest = Math.max(steepest, drop);
    if (peak - smooth[i] < minDrop || steepest < minDrop / 3) continue;
    const tolerance = Math.max(0.06, Math.min(step * 0.12, steepest * 0.45));
    const support = smooth.slice(i + 1, i + 1 + toeConfirmationSamples);
    if (support.every((z, j) => z >= smooth[i] - (j + 1) * tolerance)) return i * step;
  }
  return 0;
}

/**
 * Resample `ring` at uniform intervals and compute outward unit normals from `orientation`.
 * @param {Array<[number, number]>} ring - Closed polygon ring vertices.
 * @param {number} step - Target spacing between perimeter samples.
 * @param {number} orientation - Winding sign (`1` or `-1`) from `signedArea`.
 * @returns {Array<{x: number, y: number, nx: number, ny: number}>}
 */
function perimeterProfiles(ring, step, orientation) {
  const lengths = ring.map(([x, y], i) => {
    const [nextX, nextY] = ring[(i + 1) % ring.length];
    return Math.hypot(nextX - x, nextY - y);
  });
  const perimeter = lengths.reduce((sum, length) => sum + length, 0);
  const count = Math.max(7, Math.ceil(perimeter / step));
  const points = [];
  let segment = 0, start = 0;
  for (let i = 0; i < count; i++) {
    const distance = i * perimeter / count;
    while (distance > start + lengths[segment]) start += lengths[segment++];
    const [x, y] = ring[segment], [endX, endY] = ring[(segment + 1) % ring.length];
    const ratio = (distance - start) / lengths[segment];
    points.push([x + (endX - x) * ratio, y + (endY - y) * ratio]);
  }
  return points.map(([x, y], i) => {
    const [beforeX, beforeY] = points[(i - 1 + count) % count];
    const [afterX, afterY] = points[(i + 1) % count];
    const dx = afterX - beforeX, dy = afterY - beforeY;
    const length = Math.hypot(dx, dy);
    return { x, y, nx: length ? orientation * dy / length : 0, ny: length ? -orientation * dx / length : 0 };
  });
}

/**
 * Follow outward perimeter profiles only as far as a supported toe or rim and union with `zone`.
 * Shifts rings to a local origin before `polygonClipping` to avoid precision slivers on large coordinates.
 * @param {object} terrain - Terrain raster grid (`width`, `height`, `bbox`, `elevations`, `noData`).
 * @param {object} zone - Primary zone `{ points, holes, type }`.
 * @returns {{points: Array, holes: Array, area: number, addedArea: number, limited: boolean}}
 */
export function traceCurrentFeature(terrain, zone) {
  const base = [zone.points, ...(zone.holes || [])].map(ring => ring.map(({ x, y }) => [x, y]));
  const outer = base[0].filter(([x, y], i, r) => !i || x !== r[i - 1][0] || y !== r[i - 1][1]);
  if (outer.length > 1 && outer.at(-1)[0] === outer[0][0] && outer.at(-1)[1] === outer[0][1]) outer.pop();
  const orientation = Math.sign(signedArea(outer));
  if (outer.length < 3 || !orientation) throw new Error("The Primary area needs a valid outline.");
  const baseArea = Math.abs(signedArea(outer)) - base.slice(1).reduce((n, r) => n + Math.abs(signedArea(r)), 0);
  const original = { points: zone.points, holes: zone.holes || [], area: baseArea, addedArea: 0, limited: false };
  const ground = groundModel(terrain, outer);
  if (!ground) return { ...original, limited: true };
  const sign = zone.type === "cut" ? 1 : -1;
  let limited = false;
  /**
   * Measure supported outward expansion along one perimeter normal `(nx, ny)`.
   * Starts one cell inward to catch ending slopes and stops if relief rises toward another feature.
   */
  function extension(x, y, nx, ny) {
    // Start one cell inward to recognize a slope that is already ending at the Primary edge.
    const inside = sign * ground.elevationAt(x - ground.step * nx, y - ground.step * ny);
    const profile = [];
    const across = 1.5 * ground.step;
    for (let d = 0; d <= ground.margin; d += ground.step) {
      const px = x + d * nx, py = y + d * ny;
      const z = ground.elevationAt(px, py);
      if (!Number.isFinite(z)) break;
      // Soften isolated bumps across the slope while retaining the centre reading.
      const left = ground.elevationAt(px - across * ny, py + across * nx);
      const right = ground.elevationAt(px + across * ny, py - across * nx);
      const height = Number.isFinite(left) && Number.isFinite(right) ? (z + median([left, z, right])) / 2 : z;
      profile.push(sign * height);
    }
    const hasInwardSample = Number.isFinite(inside);
    if (hasInwardSample) profile.unshift(inside);
    const toe = localToe(profile, ground.step);
    if (toe > 0 && profile[0] - profile[Math.round(toe / ground.step)] >= 0.75) {
      return Math.max(0, toe - (hasInwardSample ? ground.step : 0));
    }
    let low = sign * ground.reliefAt(x, y);
    if (!Number.isFinite(low)) { limited = true; return 0; }
    if (low < ground.threshold) return 0;
    for (let d = ground.step; d <= ground.margin; d += ground.step) {
      const relief = sign * ground.reliefAt(x + d * nx, y + d * ny);
      if (!Number.isFinite(relief)) break;
      if (relief < ground.threshold) return d - ground.step / 2;
      // Rising again after approaching the toe or rim can indicate another feature.
      if (relief - low > Math.max(0.5, 2 * ground.threshold)) break;
      low = Math.min(low, relief);
    }
    limited = true;
    return 0;
  }

  const samples = perimeterProfiles(outer, ground.step, orientation);
  const distances = samples.map(({ x, y, nx, ny }) => extension(x, y, nx, ny));
  const offsets = distances.map((distance, i) => {
    const count = distances.length;
    // A single profile cannot pull the boundary far beyond its neighbours.
    const supported = median([-3, -2, -1, 0, 1, 2, 3].map(j => distances[(i + j + count) % count]));
    return Math.min(distance, supported > 0 ? supported + 0.8 * ground.step : 0);
  });
  if (!offsets.some(distance => distance > 0)) return { ...original, limited };
  const proposed = samples.map(({ x, y, nx, ny }, i) => {
    // Taper sudden jumps without growing past the supported distance or bridging a gap.
    const before = offsets[(i - 1 + offsets.length) % offsets.length];
    const after = offsets[(i + 1) % offsets.length];
    const distance = Math.min(offsets[i], (before + 2 * offsets[i] + after) / 4);
    return [x + nx * distance, y + ny * distance];
  });
  // Work near the origin to limit clipping errors with large map coordinates.
  const [originX, originY] = outer[0];
  /** Translate a ring relative to `outer[0]` to preserve floating-point precision during clipping. */
  const toLocal = ring => ring.map(([x, y]) => [x - originX, y - originY]);
  const originalPolygon = [toLocal(outer)];
  const combined = polygonClipping.union(originalPolygon, [toLocal(proposed)]);
  // Keep the connected part that contains the Primary polygon, allowing for numerical slivers.
  const merged = combined.find(polygon => polygonClipping.difference(originalPolygon, polygon)
    .every(sliver => Math.abs(signedArea(sliver[0])) < 1e-5));
  if (!merged) return { ...original, limited: true };
  const rings = [...merged.map(ring => ring.map(([x, y]) => [x + originX, y + originY])), ...base.slice(1)];
  const area = Math.abs(signedArea(rings[0])) - rings.slice(1).reduce((n, r) => n + Math.abs(signedArea(r)), 0);
  if (area <= baseArea + 1e-6) return { ...original, limited };
  const [points, ...holes] = rings.map(r => r.map(([x, y]) => ({ x, y })));
  return { points, holes, area, addedArea: area - baseArea, limited };
}
