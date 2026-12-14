import assert from "node:assert/strict";
import test from "node:test";
import polygonClipping from "polygon-clipping";
import { traceCurrentFeature } from "../src/tools/currentVolumeBoundary.js";

const width = 150, height = 88;
const ring = pairs => pairs.map(([x, y]) => ({ x, y }));
const points = ring([[24.25, 32], [112.5, 32], [112.5, 49], [24.25, 49], [24.25, 32]]);
const hole = ring([[29, 38], [34, 38], [34, 42], [29, 42], [29, 38]]);
const polygon = zone => [zone.points, ...zone.holes].map(r => r.map(({ x, y }) => [x, y]));

function relief(x, y) {
  if (x < 65 || x > 113) return 0; // The left half of the saved outline is level.
  if (y < 27 && y > 22) return 9; // A separate raised strip across the tracks.
  return Math.max(0, Math.min(5, 58 - y, y - 32));
}

function terrain(type, profile) {
  const elevations = Float32Array.from({ length: width * height }, (_, index) => {
    const x = index % width + 0.5, y = height - Math.floor(index / width) - 0.5;
    const delta = profile(x, y);
    if (!Number.isFinite(delta)) return -9999;
    return 460 + 0.04 * x + 0.06 * y + (type === "cut" ? delta : -delta);
  });
  return { width, height, bbox: [0, 0, width, height], elevations, noData: -9999 };
}

for (const type of ["cut", "fill"]) {
  test(type + " preserves the full approved outline and extends only supported edges", () => {
    for (const outer of [points, points.slice().reverse()]) {
      const zone = { points: outer, holes: [hole], type };
      const result = traceCurrentFeature(terrain(type, relief), zone);
      assert.deepEqual(polygonClipping.difference(polygon(zone), polygon(result)), []);
      assert.ok(result.addedArea > 120);
      // Interpolation can move the toe by one raster cell. The strip across the yard stays out.
      assert.ok(result.points.every(p => p.y >= 31 - 1e-6));
      assert.deepEqual(result.holes, [hole]);

      const flat = traceCurrentFeature(terrain(type, () => 0), zone);
      assert.deepEqual(flat.points, outer);
      assert.equal(flat.addedArea, 0);

      const missing = terrain(type, (x, y) =>
        x > 60 && x < 110 && y > 50 && y < 57 ? NaN : relief(x, y));
      const partial = traceCurrentFeature(missing, zone);
      assert.equal(partial.limited, true);
      const missingEdge = [[[75, 49.1], [105, 49.1], [105, 60], [75, 60]]];
      assert.deepEqual(polygonClipping.intersection(polygon(partial), missingEdge), []);
    }
  });
}

for (const type of ["cut", "fill"]) {
  test(type + " follows a side slope to the local terrace when the surrounding datum misses it", () => {
    const zone = { points, holes: [], type };
    const terraced = terrain(type, (x, y) => {
      if (x < 38 || x > 106 || y < 28 || y > 61) return 0;
      return -12 + Math.max(0, Math.min(6, (55 - y) * 0.8));
    });
    const result = traceCurrentFeature(terraced, zone);
    const extension = [[[48, 51], [95, 51], [95, 54], [48, 54]]];
    assert.deepEqual(polygonClipping.difference(extension, polygon(result)), []);
    const nextTerrace = [[[48, 59], [95, 59], [95, 61], [48, 61]]];
    assert.deepEqual(polygonClipping.intersection(nextTerrace, polygon(result)), []);
  });
}

test("a narrow terrain profile cannot pull the outline beyond its neighbours", () => {
  const zone = { points, holes: [], type: "cut" };
  const withSpur = terrain(zone.type, (x, y) => {
    if (Math.abs(x - 81.5) <= 1 && y < 39) {
      return Math.max(0, Math.min(5, (y - 14) * 0.25));
    }
    return relief(x, y);
  });
  const result = traceCurrentFeature(withSpur, zone);
  const spur = [[[77, 17], [86, 17], [86, 29], [77, 29]]];
  assert.deepEqual(polygonClipping.intersection(polygon(result), spur), []);
  assert.ok(result.points.some(p => p.y > 54));
});
