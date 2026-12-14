// Transfer membership by map coordinates. An index from a different overview
// identifies a different spot, even when the survey and geographic extent match.
/**
 * Remap saved primary core cell indices onto a target raster grid by map coordinates.
 * Coordinates prevent overview-resolution mismatches where identical cell indices refer to different spots.
 * @param {object} source - Saved core descriptor containing `raster` JSON and `cells`.
 * @param {object} data - Target raster `{ width, height, bbox, diffs, validMask }`.
 * @param {string} type - Zone mode (`"cut"` or `"fill"`).
 * @param {Set<number>} claimed - Cell indices already owned by other zones.
 * @returns {number[]} Valid, matching-sign cell indices in the target grid.
 */
export function regridPrimaryCore(source, data, type, claimed) {
  let grid;
  try {
    grid = JSON.parse(source.raster);
  } catch {
    return [];
  }
  if (!Array.isArray(grid) || !Array.isArray(grid[2])) return [];
  const [oldWidth, oldHeight, oldBounds] = grid;
  const [oldLeft, oldBottom, oldRight, oldTop] = oldBounds;
  if (!(oldWidth > 0 && oldHeight > 0 && oldRight > oldLeft && oldTop > oldBottom)) return [];
  const oldStepX = (oldRight - oldLeft) / oldWidth;
  const oldStepY = (oldTop - oldBottom) / oldHeight;
  const oldCells = new Set(source.cells);
  let minColumn = oldWidth, maxColumn = -1, minRow = oldHeight, maxRow = -1;
  for (const cell of oldCells) {
    if (!Number.isInteger(cell) || cell < 0 || cell >= oldWidth * oldHeight) continue;
    const column = cell % oldWidth;
    const row = Math.floor(cell / oldWidth);
    minColumn = Math.min(minColumn, column);
    maxColumn = Math.max(maxColumn, column);
    minRow = Math.min(minRow, row);
    maxRow = Math.max(maxRow, row);
  }
  if (maxRow < 0) return [];

  const { width, height, bbox: [left, bottom, right, top], diffs, validMask } = data;
  const stepX = (right - left) / width;
  const stepY = (top - bottom) / height;
  const firstColumn = Math.max(0, Math.floor((oldLeft + minColumn * oldStepX - left) / stepX));
  const lastColumn = Math.min(width, Math.ceil((oldLeft + (maxColumn + 1) * oldStepX - left) / stepX));
  const firstRow = Math.max(0, Math.floor((top - oldTop + minRow * oldStepY) / stepY));
  const lastRow = Math.min(height, Math.ceil((top - oldTop + (maxRow + 1) * oldStepY) / stepY));
  const sign = type === "cut" ? 1 : -1;
  const cells = [];
  for (let row = firstRow; row < lastRow; row++) {
    const oldRow = Math.floor((oldTop - top + (row + 0.5) * stepY) / oldStepY);
    if (oldRow < 0 || oldRow >= oldHeight) continue;
    for (let column = firstColumn; column < lastColumn; column++) {
      const cell = row * width + column;
      if (!validMask[cell] || !(sign * diffs[cell] > 0) || claimed.has(cell)) continue;
      const oldColumn = Math.floor((left - oldLeft + (column + 0.5) * stepX) / oldStepX);
      if (oldColumn >= 0 && oldColumn < oldWidth && oldCells.has(oldRow * oldWidth + oldColumn)) cells.push(cell);
    }
  }
  return cells;
}

// Grow all primary cores simultaneously. Each raster cell has at most one owner.
/**
 * Expand all primary zone cores simultaneously via 4-connected BFS down to `edge`.
 * Enforces single ownership per raster cell and stops at mask boundaries or zero/opposite diffs.
 * @param {Array<object>} zones - Zone descriptors with `coreCells`, `primary`, and `type`.
 * @param {{data: object, smoothDiffs: Float32Array|number[], mask: Uint8Array|Array}} context - Raster context.
 * @param {number} edge - Minimum smoothed elevation-difference threshold.
 * @returns {Map<object, number[]>} Grown cell lists keyed by primary zone object.
 */
export function growPrimaryCells(zones, { data, smoothDiffs, mask }, edge) {
  const { width, height } = data;
  const owners = new Int32Array(width * height).fill(-1);
  const queue = new Int32Array(owners.length);
  const groups = new Map();
  let tail = 0;
  for (let id = 0; id < zones.length; id++) {
    const zone = zones[id];
    if (zone.primary) groups.set(zone, [...zone.coreCells]);
    for (const cell of zone.coreCells) {
      owners[cell] = id;
      if (zone.primary) queue[tail++] = cell;
    }
  }
  for (let head = 0; head < tail; head++) {
    const cell = queue[head];
    const id = owners[cell];
    const zone = zones[id];
    const sign = zone.type === "cut" ? 1 : -1;
    /** Claim an unowned masked neighbor meeting both `edge` and raw diff sign checks. */
    function claim(next) {
      if (owners[next] !== -1 || !mask[next] || sign * smoothDiffs[next] < edge ||
          sign * data.diffs[next] <= 0) return;
      owners[next] = id;
      queue[tail++] = next;
      groups.get(zone).push(next);
    }
    if (cell % width > 0) claim(cell - 1);
    if (cell % width < width - 1) claim(cell + 1);
    if (cell >= width) claim(cell - width);
    if (cell + width < owners.length) claim(cell + width);
  }
  return groups;
}

// A shared cell edge connects areas. A corner or a gap does not connect them.
/**
 * Group primary footprints that share at least one 4-connected cell edge and matching cut/fill type.
 * Uses union-find so diagonal corner touches and gaps remain separate groups.
 * @param {Array<{zone: object, cells: number[]}>} footprints - Per-zone cell footprints.
 * @param {number} width - Raster grid width in cells.
 * @returns {Array<Array<object>>} Grouped footprint arrays.
 */
export function groupTouchingPrimaryAreas(footprints, width) {
  const owners = new Map();
  const parents = footprints.map((_, index) => index);
  /** Find union-find set representative with path halving. */
  function root(index) {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]];
      index = parents[index];
    }
    return index;
  }
  /** Union two footprint indices if both exist and share the same cut/fill type. */
  function join(index, other) {
    if (other === undefined || footprints[index].zone.type !== footprints[other].zone.type) return;
    const a = root(index), b = root(other);
    if (a !== b) parents[Math.max(a, b)] = Math.min(a, b);
  }
  footprints.forEach(({ cells }, index) => {
    for (const cell of cells) {
      join(index, owners.get(cell));
      owners.set(cell, index);
    }
  });
  for (const [cell, index] of owners) {
    if (cell % width !== width - 1) join(index, owners.get(cell + 1));
    join(index, owners.get(cell + width));
  }

  const groups = new Map();
  footprints.forEach((footprint, index) => {
    const id = root(index);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(footprint);
  });
  return [...groups.values()];
}

// One cell of erosion exposes a lobe joined to ordinary edge growth by a
// thin bridge. Assign the peeled cells to their nearest connected interior.
/**
 * Isolate weakly-bridged lobes inside a growth component via 1-cell interior erosion and flood fill.
 * Prevents large side lobes attached by a narrow neck from being silently absorbed as normal edge growth.
 * @param {number[]} component - Candidate cell indices added at the current contour step.
 * @param {function(number): number[]} neighbours - 4-connected neighbor lookup.
 * @param {Map<number, number>} owner - Previously assigned cell ownership map.
 * @param {number} minimumSize - Minimum cell count required to flag a lobe.
 * @returns {number[][]} Separated lobe cell groups qualifying for review.
 */
function splitNarrowLobes(component, neighbours, owner, minimumSize) {
  const members = new Set(component);
  const interior = new Set(component.filter(cell => {
    const adjacent = neighbours(cell);
    return adjacent.length === 4 && adjacent.every(next => members.has(next) || owner.has(next));
  }));
  const lobes = [];
  const acceptedSeeds = component.filter(cell => neighbours(cell).some(next => owner.has(next)));

  for (const first of interior) {
    const region = [first];
    interior.delete(first);
    for (const cell of region) {
      for (const next of neighbours(cell)) if (interior.delete(next)) region.push(next);
    }
    if (region.length >= minimumSize / 2 &&
        !region.some(cell => neighbours(cell).some(next => owner.has(next)))) {
      lobes.push(region);
    }
  }
  if (!lobes.length) return [];

  const queue = [];
  const assigned = new Map();
  /** Queue an unassigned component cell for multi-source flood-fill partitioning. */
  function visit(cell, group) {
    if (!members.has(cell) || assigned.has(cell)) return;
    assigned.set(cell, group);
    queue.push(cell);
  }
  for (const cell of acceptedSeeds) visit(cell, 0);
  lobes.forEach((lobe, index) => {
    for (const cell of lobe) visit(cell, index + 1);
  });
  const groups = lobes.map(() => []);
  for (const cell of queue) {
    const group = assigned.get(cell);
    if (group) groups[group - 1].push(cell);
    for (const next of neighbours(cell)) visit(next, group);
  }
  return groups.filter(group => {
    if (group.length < minimumSize) return false;
    const cells = new Set(group);
    const contacts = new Set();
    for (const cell of group) {
      for (const next of neighbours(cell)) {
        if (!cells.has(next) && (members.has(next) || owner.has(next))) contacts.add(next);
      }
    }
    return contacts.size <= Math.max(2, 0.6 * Math.sqrt(group.length));
  });
}

// Analyse each zone independently, keeping the ownership assigned by growPrimaryCells.
// Half-steps resolve the midpoint of each 0.10 m interval. The final half-step is
// observation only: cells below the requested threshold never enter the footprint.
/**
 * Trace zone growth across 0.05 m elevation bands to accept steady expansion and flag anomalous `patches`.
 * Includes one extra half-step strictly for observation so sub-threshold cells never enter `accepted`.
 * @param {object} zone - Primary zone descriptor (`type`, `coreCells`, optional `coreHeight`).
 * @param {number[]} cells - Footprint cells assigned to this zone by `growPrimaryCells`.
 * @param {number[]} lookAheadCells - Sub-threshold observation cells beyond `edge`.
 * @param {{smoothDiffs: Float32Array|number[], data: {width: number}}} context - Raster context.
 * @param {number} edge - Requested cutoff height threshold.
 * @returns {{accepted: number[], patches: Array<object>}}
 */
export function inspectPrimaryGrowth(zone, cells, lookAheadCells, context, edge) {
  const { smoothDiffs, data: { width } } = context;
  const sign = zone.type === "cut" ? 1 : -1;
  const core = zone.coreCells;
  const start = zone.coreHeight ?? core.reduce((h, i) => Math.min(h, sign * smoothDiffs[i]), 15);
  const levels = [];
  for (let h = Math.min(start, 15); h > edge + 0.00001; h -= 0.05) levels.push(h);
  levels.push(edge);
  const last = levels.length - 1;
  levels.push(Math.max(0, edge - 0.05));
  const target = new Set(cells);
  const pending = new Set([...cells, ...lookAheadCells]);
  const owner = new Map(); // 0 = accepted, positive numbers identify review patches
  const buckets = levels.map(() => []);
  const patches = [];
  const recentRates = [];
  const accepted = [...core];
  /** Return 4-connected neighbor indices for cell `i`, guarding horizontal row wrap. */
  function neighbours(i) {
    const n = [i - width, i + width];
    if (i % width) n.push(i - 1);
    if (i % width !== width - 1) n.push(i + 1);
    return n;
  }
  /** Bucket an unvisited cell by its smoothed height, routing look-ahead cells past `last`. */
  function schedule(i, step) {
    if (!pending.delete(i)) return;
    if (!target.has(i)) step = last + 1;
    const height = sign * smoothDiffs[i];
    while (step < levels.length && height + 1e-7 < levels[step]) step++;
    if (step < levels.length) buckets[step].push(i);
  }
  for (const i of core) { owner.set(i, 0); pending.delete(i); }
  for (const i of core) for (const n of neighbours(i)) schedule(n, 0);

  for (let step = 0; step < levels.length; step++) {
    const added = buckets[step];
    for (const i of added) for (const n of neighbours(i)) schedule(n, step);
    const fresh = new Set(added);
    const previousSize = owner.size;
    const delta = step ? Math.max(0.001, levels[step - 1] - levels[step]) : 0.05;
    const sorted = [...recentRates].sort((a, b) => a - b);
    const typical = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
    for (const first of added) {
      if (!fresh.delete(first)) continue;
      const component = [first];
      const contacts = new Set();
      const seeds = [];
      for (const i of component) {
        for (const n of neighbours(i)) {
          if (fresh.delete(n)) component.push(n);
          if (owner.has(n)) {
            contacts.add(n);
            seeds.push([i, owner.get(n)]);
          }
        }
      }
      const minimumSize = Math.max(12, previousSize * 0.12, 4 * typical * delta);
      const narrow = contacts.size <= Math.max(2, 0.6 * Math.sqrt(component.length));
      if (step <= last && component.length >= minimumSize && seeds.every(([, id]) => id === 0)) {
        const questioned = narrow ? [component] : splitNarrowLobes(component, neighbours, owner, minimumSize);
        for (const i of component) owner.set(i, 0);
        for (const group of questioned) {
          const id = patches.length + 1;
          const anchor = group.reduce((first, cell) => Math.min(first, cell), Infinity);
          patches.push({ anchor, cells: [], height: levels[step], initial: group.length, next: 0, step, included: false });
          for (const i of group) owner.set(i, id);
        }
      } else {
        // When a new band touches two branches, give its cells to the nearest
        // existing branch, with accepted terrain winning an equal-distance tie.
        seeds.sort((a, b) => a[1] - b[1]);
        const members = new Set(component);
        for (const [i, id] of seeds) {
          if (!members.delete(i)) continue;
          owner.set(i, id);
          for (const n of neighbours(i)) if (members.has(n)) seeds.push([n, id]);
        }
      }
      for (const i of component) {
        const id = owner.get(i);
        if (id > 0) {
          const patch = patches[id - 1];
          if (step === patch.step + 1) patch.next++;
          if (step <= last) patch.cells.push(i);
        } else if (step <= last) accepted.push(i);
      }
    }
    recentRates.push(added.length / delta);
    if (recentRates.length > 4) recentRates.shift();
  }
  return { accepted, patches };
}
