import assert from "node:assert/strict";
import test from "node:test";
import { groupTouchingPrimaryAreas } from "../src/tools/primaryGrowth.js";

const footprint = (id, cells, type = "cut") => ({ zone: { id, type }, cells });
const members = groups => groups.map(group => group.map(({ zone }) => zone.id));

test("all areas linked by shared edges merge, including areas around a centre", () => {
  const north = footprint("north", [12]);
  const west = footprint("west", [21]);
  const south = footprint("south", [32]);
  const centre = footprint("centre", [22]);
  const east = footprint("east", [23]);
  assert.deepEqual(members(groupTouchingPrimaryAreas([north, west, south, centre, east], 10)),
    [["north", "west", "south", "centre", "east"]]);
});

test("a gap, a diagonal, a raster row boundary and mixed types stay separate", () => {
  const groups = groupTouchingPrimaryAreas([
    footprint("cut", [12, 19]),
    footprint("diagonal", [23]),
    footprint("gap", [14]),
    footprint("next row", [20]),
    footprint("fill", [13], "fill")
  ], 10);
  assert.deepEqual(members(groups), [["cut"], ["diagonal"], ["gap"], ["next row"], ["fill"]]);
});

test("only included cells can connect separate source areas", () => {
  const left = footprint("left", [21]);
  const right = footprint("right", [23, 24]);
  assert.deepEqual(members(groupTouchingPrimaryAreas([left, right], 10)), [["left"], ["right"]]);
  assert.deepEqual(members(groupTouchingPrimaryAreas([left, footprint("right", [22, ...right.cells])], 10)),
    [["left", "right"]]);
});
