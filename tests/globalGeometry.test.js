import test from "node:test";
import assert from "node:assert/strict";
import { globalGeometry, measureGlobal } from "../src/tools/globalGeometry.js";

test("Global keeps horizontal vertices and resamples profiles per survey", () => {
  const file = globalGeometry({ kind: "Line", startCoord: { x: 100, y: 200, z: 9 },
    endCoord: { x: 103, y: 204, z: 20 }, chartData: { totalDist: 88 } }, "A");
  assert.deepEqual(file.vertices, [{ x: 100, y: 200 }, { x: 103, y: 204 }]);
  assert.equal(file.chartData, undefined);
  const line = measureGlobal(file, x => x, { x: 100, y: 200 });
  assert.equal(line.chartData.totalDist, 5);
  assert.equal(line.chartData.elevChange, 3);
  assert.equal(line.startPoint.x, 0);
  assert.equal(measureGlobal(file, () => 24).chartData.elevations.at(-1), 24);
});

test("Global multi-point elevations use the active map", () => {
  const pts = globalGeometry({ kind: "Point", members: [{ lon: 1, lat: 2 }, { lon: 3, lat: 4 }] }, "A", xy => xy);
  const result = measureGlobal(pts, (x,y) => x + y, null, xy => xy);
  assert.deepEqual(result.members.map(p => p.elevation), [3,7]);
});

test("Global areas reject absent terrain and pass fresh heights to the volume calculation", () => {
  const file = globalGeometry({ kind: "Volume", points: [{ x:0,y:0 }, { x:1,y:0 }, { x:0,y:1 }] }, "A");
  assert.throws(() => measureGlobal(file, () => undefined), /Terrain unavailable/);
  assert.throws(() => globalGeometry({ kind: "Line" }, "A"), /Missing map/);
  const area = measureGlobal(file, () => 17, null, null, points => {
    assert.equal(points[0].z, 17);
    return { area2D: 0.5, perimeter: 3.41, cutVolume: 0, fillVolume: 0, netVolume: 0, referenceElevation: 17 };
  });
  assert.equal(area.referenceElevation, 17);
});
