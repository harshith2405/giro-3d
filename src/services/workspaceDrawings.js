import { state } from "../core/state.js";
import { deleteFile, isDrawingFile, listSurveyFiles, uploadToStorage } from "./api.js";
import { generateReportPDF } from "./savedReports.js";

export const destinations = { Line: "Path Profiles", Volume: "Volumes", Roi: "Saved ROIs" };
const storageTypes = { Point: "points", Line: "reports", Volume: "volumes", Layer: "layers", Folder: "feature-folders", Link: "feature-links", Roi: "rois" };
/**
 * Extracts plain `{ x, y, z }` coordinates from a 3D vector for JSON serialization.
 * @param {{ x: number, y: number, z: number }} vec - Vector-like object.
 * @returns {{ x: number, y: number, z: number }} Plain coordinate object.
 */
const xyz = ({ x, y, z }) => ({ x, y, z });

/**
 * Captures the active Point, Line, or Volume tool state into a UUID-keyed workspace drawing record.
 * @param {"Point"|"Line"|"Volume"} kind - Drawing geometry kind.
 * @param {string} name - User-supplied drawing title.
 * @param {string} folder - Destination folder name.
 * @returns {Object} Serializable drawing payload.
 */
export function captureDrawing(kind, name, folder) {
  const id = crypto.randomUUID();
  const data = state.activeToolSaveData;
  const record = {
    id, kind, name, folder, timestamp: new Date().toISOString(), isOfficial: !window.isDumpDraw
  };
  if (kind === "Point") {
    return { ...record, lon: data.lon, lat: data.lat, elevation: data.z, point: xyz(state.pointDrawPoint) };
  }
  if (kind === "Line") {
    return {
      ...record, startPoint: xyz(state.measureStartPoint), endPoint: xyz(state.measureEndPoint),
      startCoord: xyz(state.measureStartCoord), endCoord: xyz(state.measureEndCoord),
      chartData: structuredClone(data)
    };
  }
  /** Formats a numeric measurement with locale grouping (up to 2 decimals) and its unit. */
  const formatted = (value, unit) => value.toLocaleString(undefined, { maximumFractionDigits: 2 }) + " " + unit;
  return {
    ...record, points: state.volumePoints.map(p => xyz(p.coord)),
    area2D: formatted(data.area2D, "m²"), perimeter: formatted(data.perimeter, "m"),
    cutVolume: formatted(data.cutVolume, "m³"), fillVolume: formatted(data.fillVolume, "m³"),
    netVolume: formatted(data.netVolume, "m³")
  };
}

/**
 * Deletes a workspace drawing JSON file from storage using its `drawing-<id>.json` invariant name.
 * @param {Object} project - Active project configuration.
 * @param {{ id: string, kind: string }} record - Drawing record to remove.
 * @returns {Promise<Response>} Delete API response.
 */
export function deleteDrawing(project, record) {
  return deleteFile(storageTypes[record.kind], "drawing-" + record.id + ".json", project);
}

/**
 * Persists a workspace drawing to storage, uploading its profile PDF (for filed Lines) before its JSON.
 * Writing JSON last acts as the commit point so retries reuse the same keys if PDF upload succeeded.
 * @param {Object} project - Active project configuration.
 * @param {Object} record - Drawing record to persist.
 * @param {{ metadataOnly?: boolean }} [options] - Set `metadataOnly` to skip PDF regeneration on edits.
 * @returns {Promise<void>}
 */
export async function writeDrawing(project, record, { metadataOnly = false } = {}) {
  const type = storageTypes[record.kind];
  const stem = "drawing-" + record.id;
  if (!metadataOnly && record.kind === "Line" && record.folder) {
    const pdf = generateReportPDF(record.name, record.chartData.currentProfileData);
    await uploadToStorage(type, stem + ".pdf", pdf.output("blob"), "application/pdf", project);
  }
  // JSON is the commit point. Retry uses the same keys even if the PDF already uploaded.
  await uploadToStorage(type, stem + ".json", JSON.stringify(record), "application/json", project);
}

export async function renameLegacyDrawing(project, record, name) {
  const [original] = await readFiledLayerSources(project, record.kind, new Set([record.id]));
  if (!original) throw new Error("The saved file could not be found.");
  const { id, legacy, kind, ...metadata } = original;
  const type = storageTypes[kind];
  const fileName = id.slice(type.length + 1);
  await uploadToStorage(type, fileName, JSON.stringify({ ...metadata, name }), "application/json", project);
  return { ...original, name };
}

// Older profile and volume files predate the workspace ID scheme. Read them in their survey context.
/**
 * Loads legacy (non-UUID `drawing-*`) Volume or Line JSON files in their original survey context.
 * Filters out records missing required geometry so malformed files do not break layer rendering.
 * @param {Object} project - Active project configuration.
 * @param {"Point"|"Line"|"Volume"} kind - Drawing geometry kind to load.
 * @returns {Promise<Array<Object>>} Valid legacy drawing source objects.
 */
export async function readFiledLayerSources(project, kind, ids) {
  if (kind === "Point") return [];
  const type = storageTypes[kind];
  const files = (await listSurveyFiles(type, project)).filter(f => f.fileName.endsWith(".json") && !isDrawingFile(f.fileName) && (!ids || ids.has(type + "/" + f.fileName)));
  const records = await Promise.all(files.map(async file => {
    const response = await fetch(file.url, { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load filed drawings.");
    const data = await response.json();
    if ((kind === "Volume" || kind === "Roi") && !data.points?.length) return null;
    if (kind === "Line" && !(data.startPoint && data.endPoint && data.chartData?.elevations?.length)) return null;
    return { ...data, id: type + "/" + file.fileName, kind, legacy: true, name: data.name || data.title || file.fileName.split("/").pop().slice(0, -5) };
  }));
  return records.filter(Boolean);
}

/**
 * Reads all shared `drawing-*.json` workspace records across all drawing and folder storage types.
 * Verifies each payload's `kind` and UUID filename match `drawing-<id>.json` to reject corrupt items.
 * @param {Object} project - Active project configuration.
 * @returns {Promise<Array<Object>>} Flattened list of validated drawing records.
 */
export async function readDrawings(project) {
  const groups = await Promise.all(Object.entries(storageTypes).map(async ([kind, type]) => {
    const files = (await listSurveyFiles(type, project, true)).filter(f => f.fileName.endsWith(".json"));
    return Promise.all(files.map(async file => {
      const response = await fetch(file.url, { cache: "no-store" });
      if (!response.ok) throw new Error("Could not read a survey drawing.");
      const record = await response.json();
      if (record.kind !== kind || "drawing-" + record.id + ".json" !== file.fileName) {
        throw new Error("Invalid survey drawing.");
      }
      return record;
    }));
  }));
  return groups.flat();
}

