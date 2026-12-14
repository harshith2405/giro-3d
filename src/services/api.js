// src/services/api.js
// S3 / AWS Lambda backend client for storage, uploads, and deletions

import { state } from "../core/state.js";
import { getReportsFolder } from "../ui/roleGating.js";
import { showCustomConfirm, showCustomAlert } from "../ui/dialogs.js";

export const API_BASE = "https://zkhfgqgrwj.execute-api.ap-south-2.amazonaws.com/upload-url";

/**
 * Deletes a stored survey file across reports, ROIs, volumes, shapes, lines, or points.
 * Lambda API requires `fileName` in both the query string and JSON body, routed via `storageLocation`.
 * @param {string} type - Storage category (e.g. `"reports"`, `"volumes"`, `"points"`).
 * @param {string} fileName - Target file name to delete.
 * @param {Object} [project=state.activeProject] - Active project configuration.
 * @returns {Promise<Response>} Fetch response from the delete endpoint.
 */
export async function deleteFile(type, fileName, project = state.activeProject) {
  if (!project) throw new Error("No active project");
  const location = storageLocation(fileName, project);
  const delUrl = `${API_BASE}?projectId=${encodeURIComponent(project.folderName)}&surveyId=${encodeURIComponent(location.surveyId)}&type=${encodeURIComponent(type)}&fileName=${encodeURIComponent(fileName)}&folder=${encodeURIComponent(location.folder)}`;
  const res = await fetch(delUrl, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectId: project.folderName,
      ...location,
      type: type,
      fileName
    })
  });
  if (!res.ok) throw new Error('Delete failed: ' + res.status);
  return res;
}

/**
 * Prompts the user for confirmation, deletes a stored file, and invokes an optional callback.
 * Keeps the legacy `url` signature parameter for compatibility while deleting by `type` and `fileName`.
 * @param {string} url - Unused legacy file URL kept for caller compatibility.
 * @param {string} type - Storage category (e.g. `"reports"`, `"volumes"`).
 * @param {string} fileName - Target file name to delete.
 * @param {Function|null} [onDeleted=null] - Callback invoked after successful deletion.
 * @returns {Promise<void>}
 */
export async function deleteFileByUrl(url, type, fileName, onDeleted = null) {
  const confirmed = await showCustomConfirm("Delete this item? This cannot be undone.", "Delete Item", true);
  if (!confirmed) return;
  try {
    await deleteFile(type, fileName);
    if (typeof onDeleted === 'function') onDeleted();
  } catch (err) {
    console.error('Delete error:', err);
    await showCustomAlert("Failed to delete: " + err.message, "Error", "error");
  }
}

/**
 * Requests a pre-signed S3 upload URL from the backend and uploads the payload via HTTP PUT.
 * @param {string} type - Storage category.
 * @param {string} fileName - Destination file name.
 * @param {Blob|string} blobOrText - File payload to upload.
 * @param {string} [contentType="application/json"] - MIME type for both URL signing and PUT upload.
 * @param {Object} [project=state.activeProject] - Active project configuration.
 * @returns {Promise<Response>} Response from the S3 PUT request.
 */
export async function uploadToStorage(type, fileName, blobOrText, contentType = "application/json", project = state.activeProject) {
  if (!project) throw new Error("No active project");
  const res = await fetch(API_BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId: project.folderName,
      ...storageLocation(fileName, project),
      type,
      fileName
    })
  });
  if (!res.ok) throw new Error(`Failed to get upload URL for ${fileName}`);
  const { uploadUrl } = await res.json();
  const putRes = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: blobOrText
  });
  if (!putRes.ok) throw new Error(`Failed to upload ${fileName} to storage`);
  return putRes;
}

/**
 * Checks whether a filename follows the UUID-based workspace drawing naming invariant.
 * @param {string} name - Candidate file name.
 * @returns {boolean} True if `name` matches `drawing-<uuid>.(json|pdf)`.
 */
export function isDrawingFile(name) {
  return /^drawing-[0-9a-f-]{36}\.(json|pdf)$/i.test(name);
}

/**
 * Resolves the `{ surveyId, folder }` storage target for a given file name.
 * Routes UUID drawing files to the shared workspace `"reports"` folder so user and legacy items stay isolated.
 * @param {string} name - Target file name (or `""` to query the regular survey folder).
 * @param {Object} [project=state.activeProject] - Active project configuration.
 * @returns {{ surveyId: string, folder: string }} Storage location descriptor.
 */
export function storageLocation(name, project = state.activeProject) {
  return isDrawingFile(name)
    ? { surveyId: project.workspaceSurveyId || project.surveyId, folder: "reports" }
    : { surveyId: project.surveyId, folder: getReportsFolder() };
}

/**
 * Lists stored survey files, optionally restricted to shared `drawing-*` workspace items.
 * Merges legacy and shared workspace locations without duplicates and disables HTTP caching.
 * @param {string} type - Storage category.
 * @param {Object} project - Target project configuration.
 * @param {boolean} [sharedOnly=false] - When true, returns only shared `drawing-*` files.
 * @returns {Promise<Array<Object>>} Array of stored file descriptors.
 */
export async function listSurveyFiles(type, project, sharedOnly = false) {
  /**
   * Fetches the file listing for a single `{ surveyId, folder }` storage location with `no-store` caching.
   * @param {{ surveyId: string, folder: string }} location - Storage location parameters.
   * @returns {Promise<Array<Object>>} File entries returned by the listing endpoint.
   */
  async function list(location) {
    const query = new URLSearchParams({ projectId: project.folderName, type, ...location });
    const response = await fetch(API_BASE + "?" + query, { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load survey files.");
    return response.json();
  }
  const shared = { surveyId: project.workspaceSurveyId || project.surveyId, folder: "reports" };
  const regular = storageLocation("", project);
  if (sharedOnly) return (await list(shared)).filter(f => isDrawingFile(f.fileName));
  if (regular.folder === shared.folder && regular.surveyId === shared.surveyId) return list(regular);
  const [legacy, drawings] = await Promise.all([list(regular), list(shared)]);
  return [...legacy.filter(f => !isDrawingFile(f.fileName)), ...drawings.filter(f => isDrawingFile(f.fileName))];
}

// Global attachment for compatibility
window.deleteFileByUrl = deleteFileByUrl;
