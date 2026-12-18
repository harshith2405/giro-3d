// Only horizontal EPSG:3395 geometry is shared. Heights belong to a survey.
export function globalGeometry(record, project, projectPoint) {
  const { kind } = record;
  let vertices;
  if (kind === "Point") vertices = (record.members || [record]).map(p => {
    const [x, y] = projectPoint([p.lon, p.lat]);
    return { x, y };
  });
  else if (kind === "Line") vertices = [record.startCoord, record.endCoord];
  else vertices = record.points;
  const min = { Point: 1, Line: 2, Volume: 3, Roi: 3 }[kind];
  if (!min || !vertices || vertices.length < min || vertices.some(p => !Number.isFinite(p?.x) || !Number.isFinite(p.y))) {
    throw new Error("Missing map coordinates. Open the original survey and redraw this file.");
  }
  return { kind, project, crs: "EPSG:3395", vertices: vertices.map(({ x, y }) => ({ x, y })) };
}

export function measureGlobal(file, sample, reference, unproject, volume) {
  const { kind, vertices } = file;
  const elevation = (x, y) => {
    const z = sample(x, y);
    if (!Number.isFinite(z)) throw new Error("Terrain unavailable here. Check survey coverage or retry after loading.");
    return z;
  };
  const local = p => ({ x: p.x - (reference?.x || 0), y: p.y - (reference?.y || 0), z: p.z });
  const points = vertices.map(({ x, y }) => ({ x, y, z: elevation(x, y) }));
  if (kind === "Point") {
    const members = points.map((p, i) => {
      const [lon, lat] = unproject([p.x, p.y]);
      return { kind, id: file.id + "-" + i, name: "Point " + (i + 1), lon, lat, elevation: p.z, point: local(p) };
    });
    return { ...members[0], ...file, ...(members.length > 1 ? { members } : {}) };
  }
  if (kind === "Line") {
    const [a, b] = points;
    const totalDist = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(60, Math.min(400, Math.floor(totalDist / 0.8)));
    const currentProfileData = [], elevations = [], distances = [];
    let surfDist = 0;
    for (let i = 0; i <= n; i++) {
      const x = a.x + (b.x - a.x) * i / n, y = a.y + (b.y - a.y) * i / n;
      const z = elevation(x, y);
      if (i) surfDist += Math.hypot(totalDist / n, z - elevations[i - 1]);
      currentProfileData.push({ x, y, z, elev: z, dist: totalDist * i / n });
      distances.push((totalDist * i / n).toFixed(1));
      elevations.push(z);
    }
    return { ...file, startCoord: a, endCoord: b, startPoint: local(a), endPoint: local(b),
      chartData: { currentProfileData, elevations, distances, totalDist, surfDist, elevChange: Math.abs(a.z - b.z) } };
  }
  const result = { ...file, points };
  if (volume) {
    const metrics = volume(points, [], elevation);
    for (const key of ["area2D", "perimeter", "cutVolume", "fillVolume", "netVolume"]) {
      result[key] = metrics[key].toLocaleString(undefined, { maximumFractionDigits: 2 }) +
        (key === "area2D" ? " m²" : key === "perimeter" ? " m" : " m³");
    }
    result.referenceElevation = metrics.referenceElevation;
  }
  return result;
}
