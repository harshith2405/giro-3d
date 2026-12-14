import { state } from "../core/state.js";
import { getReportsFolder } from "../ui/roleGating.js";
import { API_BASE, uploadToStorage } from "./api.js";

const type = "primary";
const records = new Map();

/**
 * Builds a deterministic identifier key for a project and comparison survey pair.
 * @param {Object} project - Active project configuration.
 * @param {string} pastSurveyKey - Identifier of the baseline past survey.
 * @returns {string} Serialized composite key.
 */
export function primaryPairKey(project, pastSurveyKey) {
  return JSON.stringify([project.folderName, project.surveyId, pastSurveyKey]);
}

/**
 * Builds a fingerprint of diff-raster dimensions and bounding box to pair Primary areas with matching rasters.
 * @param {{ width: number, height: number, bbox: number[] }} data - Difference raster metadata.
 * @returns {string} Serialized raster fingerprint.
 */
export function primaryRasterKey(data) {
  return JSON.stringify([data.width, data.height, data.bbox]);
}

/**
 * Loads and caches saved IBM Primary areas for a survey pair, or initializes an empty record.
 * Validates payload version and composite key to reject mismatched files, bypassing HTTP cache.
 * @param {Object} project - Active project configuration.
 * @param {string} pastSurveyKey - Baseline survey identifier.
 * @param {{ width: number, height: number, bbox: number[] }} data - Current diff raster metadata.
 * @returns {Promise<Object>} Loaded or initialized Primary areas record.
 */
export async function loadPrimaryAreas(project, pastSurveyKey, data) {
  const key = primaryPairKey(project, pastSurveyKey);
  const cached = records.get(key);
  if (cached) return cached;

  const fileName = "ibm-" + encodeURIComponent(pastSurveyKey) + ".json";
  const query = new URLSearchParams({
    projectId: project.folderName, surveyId: project.surveyId, type, folder: getReportsFolder()
  });
  const response = await fetch(API_BASE + "?" + query, { cache: "no-store" });
  if (!response.ok) throw new Error("Could not list saved Primary areas.");
  const files = await response.json();
  const file = files.find(item => item.fileName === fileName);
  const record = { key, project, fileName, raster: primaryRasterKey(data), zones: [], edge: null, status: "" };
  if (file) {
    const stored = await fetch(file.url, { cache: "no-store" });
    if (!stored.ok) throw new Error("Could not open saved Primary areas.");
    const payload = await stored.json();
    if (payload.version !== 1 || payload.key !== key || !Array.isArray(payload.zones)) {
      throw new Error("The saved Primary areas do not match this survey pair.");
    }
    Object.assign(record, { raster: payload.raster, zones: payload.zones, edge: payload.edge });
  }
  records.set(key, record);
  return record;
}

/**
 * Serializes and queues an S3 upload for the active IBM Primary areas record.
 * Chains writes sequentially and guards status updates so stale completions cannot overwrite newer saves.
 * @param {Object} [record=state.ibmPrimaryRecord] - Primary areas record to persist.
 * @returns {Promise<void>|undefined} Completion promise for the queued write, or undefined if no record.
 */
export function savePrimaryAreas(record = state.ibmPrimaryRecord) {
  if (!record) return;
  /** Recursively strips transient `draped3DPoints` and `draped3DHoles` meshes before JSON serialization. */
  function serializeArea({ draped3DPoints, draped3DHoles, ...area }) {
    if (area.sourceAreas) area.sourceAreas = area.sourceAreas.map(serializeArea);
    return area;
  }
  const zones = record.zones.map(serializeArea);
  const body = JSON.stringify({ version: 1, key: record.key, raster: record.raster, zones, edge: record.edge });
  record.status = "Saving Primary areas…";
  const pending = (record.pending || Promise.resolve()).then(() =>
    uploadToStorage(type, record.fileName, body, "application/json", record.project)
  );
  record.pending = pending.then(
    () => finish("Primary areas saved.", false),
    () => finish("Could not save Primary areas. Retry to keep these changes.", true)
  );
  record.failed = false;
  window.renderIbmZonesList?.();

  /** Updates save status and refreshes the zones list only if this write is still the latest pending save. */
  function finish(status, failed) {
    // Only the newest write may change the status shown to the user.
    if (record.pending !== completion) return;
    record.status = status;
    record.failed = failed;
    if (state.ibmPrimaryRecord === record) window.renderIbmZonesList?.();
  }
  const completion = record.pending;
  return completion;
}
