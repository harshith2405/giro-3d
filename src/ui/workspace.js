import { fileEye, fileInfo, fileFocus, refreshNavigation, initFileNavigation } from "./fileControls.js";
import { Vector3 } from "three";
import { state, setLiveGuidance } from "../core/state.js";
import { projectToScreen } from "../core/camera.js";
import { proj4 } from "../config/crs.js";
import { globalGeometry, measureGlobal } from "../tools/globalGeometry.js";
import { listSurveyFiles, uploadToStorage, deleteFile, isDrawingFile } from "../services/api.js";
import { clearAllLeftPanelState } from "../services/clearState.js";
import { captureDrawing, deleteDrawing, destinations, readDrawings, readFiledLayerSources, renameLegacyDrawing, writeDrawing } from "../services/workspaceDrawings.js";
import { showUnifiedInfoPanel } from "./infoPanel.js";
import { showCustomAlert, showCustomConfirm, showCustomPrompt } from "./dialogs.js";
import { setScrollableFileName } from "./fileNameScroll.js";
import { buildProfile3DPointsFromElevations, getDrapedPolygon3DPoints } from "../tools/drapedMath.js";
import { initCharts } from "../tools/profileChart.js";
import { polygonVolumeMetrics, primaryGroundVolume } from "../tools/volume.js";
import { initTopography } from "./workspaceTopography.js";

/**
 * Looks up a DOM element by its ID.
 * @param {string} id
 * @returns {HTMLElement|null}
 */
const el = id => document.getElementById(id);

const nativeTool = { Line: "btnProfile", Volume: "btnDrawVolume" };
let book, activeDraw, selected, loadVersion = 0, dialogAction, dialogCreateFolder;
const books = new Map();
const visible = new Set();
const paths = new WeakMap();
const preferredDestinations = new WeakMap();
const fileTypes = { Point: "Point", Line: "Path profile", Volume: "Volume", Roi: "ROI" };
const layersFolder = { id: "layers", name: "Topography" };
const retiredPointsFolderId = "00000000-0000-8000-8000-000000000001";

let reflectLayers;
// Global occupies one shared workspace per project. Never write survey metrics here.
const globalProject = source => ({ ...source.project, surveyId: "Global", workspaceSurveyId: "Global" });
const globalKey = source => "global:" + source.project.folderName;
const globalFolder = { id: "global", name: "Global", scope: "global" };
const globalName = id => "drawing-" + id + ".json";
const globalStatus = message => { el("wsGlobalStatus").textContent = message; };

async function loadGlobal(source) {
  const version = ++source.globalVersion;
  try {
    const files = await listSurveyFiles("layers", globalProject(source), true);
    const rows = await Promise.all(files.map(async file => {
      const response = await fetch(file.url, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const r = await response.json();
      if (r.scope !== "global" || r.project !== source.project.folderName || globalName(r.id) !== file.fileName) return null;
      if (!fileTypes[r.kind] || !Array.isArray(r.vertices) || r.crs !== "EPSG:3395") return null;
      return r;
    }));
    if (source !== book || version !== source.globalVersion) return;
    source.global = new Map(rows.filter(Boolean).map(r => [r.id, r]));
    source.globalReady = true;
    source.measured.clear();
    globalStatus("");
    render();
    restoreGlobal(source);
  } catch {
    if (source === book && version === source.globalVersion) globalStatus("Couldn’t load Global. Reopen Workbench to retry.");
  }
}

function globalMeasure(file, full = false) {
  if (!book.map || book.map !== state.map) throw new Error("Wait for this survey’s terrain to load.");
  const value = measureGlobal(file, (x,y) => book.map.getElevationFast(x,y)?.elevation,
    state.instance?.reference, xy => proj4("EPSG:3395", "EPSG:4326", xy), full ? polygonVolumeMetrics : null);
  book.measured.set(file.id, value);
  return value;
}

function restoreGlobal(source, attempt = 0) {
  if (source !== book || !source.map) return;
  clearTimeout(source.globalTimer);
  let pending = false;
  for (const id of source.globalPreferences) {
    const file = source.global.get(id);
    if (!file || source.measured.has(id)) continue;
    try { globalMeasure(file); visible.add(id); } catch { pending = true; }
  }
  render();
  if (pending && attempt < 8) source.globalTimer = setTimeout(() => restoreGlobal(source, attempt + 1), 1500);
  else if (pending) globalStatus("Some drawings lack terrain coverage. Click their eye to retry.");
}

async function storeGlobal(source, row, remove = false) {
  if (source !== book || !source.globalReady) throw new Error("Wait for Global to finish loading.");
  const project = globalProject(source);
  if (remove) await deleteFile("layers", globalName(row.id), project);
  else await uploadToStorage("layers", globalName(row.id), JSON.stringify(row), "application/json", project);
  if (source !== book) return;
  source.globalVersion++;
  if (remove) {
    source.global.delete(row.id);
    source.measured.delete(row.id);
    visible.delete(row.id);
    rememberVisibility([row], false);
    if (selected === row.id) el("closeInfoPanelBtn").click();
  } else {
    source.global.set(row.id, row);
    if (source.measured.has(row.id)) Object.assign(source.measured.get(row.id), row);
    source.openFolders.add(globalFolder.id);
    if (el("wsFeaturesBody").hidden) el("wsFeaturesDisclosure").click();
  }
  globalStatus("");
  render();
}

async function editGlobal(row, remove = false) {
  const source = book;
  if (!source?.global.has(row.id)) return;
  try {
    if (remove) {
      if (await showCustomConfirm("Remove " + row.name + " from Global across every survey in this project?", "Delete from Global", true)) {
        await storeGlobal(source, row, true);
      }
      return;
    }
    const name = (await showCustomPrompt("Enter a name.", row.name, "Rename"))?.trim();
    if (name && name !== row.name) await storeGlobal(source, { ...row, name });
  } catch { globalStatus("Global update failed. Please retry."); }
}

async function copyGlobal(source, record, name) {
  const geometry = globalGeometry(record, source.project.folderName, xy => proj4("EPSG:4326", "EPSG:3395", xy));
  const origin = record.folder || record.legacy ? { survey: source.key, id: record.id } : null;
  const row = { ...geometry, origin, scope: "global", id: crypto.randomUUID(), name, featureFolderId: globalFolder.id };
  await storeGlobal(source, row);
  if (book !== source) return;
  if (source.drafts.has(record.id)) {
    source.drafts.delete(record.id);
    visible.delete(record.id);
    selected = null;
    rememberVisibility([row], true);
    select(row);
    if (selected !== row.id) el("closeInfoPanelBtn").click();
  }
  globalStatus("Saved to Global.");
}

function moveFile(record, fromFolder, saveOnly = false) {
  const source = book;
  const global = record.scope === "global";
  if (!source.globalReady && saveOnly) return showCustomAlert("Global is unavailable. Reopen Workbench to retry.", "Global", "error");
  const folders = saveOnly ? [globalFolder] : [globalFolder, layersFolder, ...featureFolders(source)];
  const options = folders.filter(f => f.id !== fromFolder).map(f => new Option(f.name, f.id));
  if (!saveOnly) options.push(new Option("＋ New folder", ""));
  el("wsFolder").replaceChildren(...options);
  const title = saveOnly ? "Save to Global" : fromFolder ? "Move file" : "Add to Planning";
  const name = source.drafts.has(record.id) ? el("wsPointName").value.trim() || record.name : record.name;
  openFolderPicker(name, title, saveOnly ? "Save" : fromFolder ? "Move" : "Add", async (name, folderId) => {
    if (source !== book) return;
    const toGlobal = folderId === globalFolder.id;
    let stored = false;
    try {
      if (toGlobal) {
        await copyGlobal(source, record, name);
      } else {
        let target = record;
        const original = global && record.origin?.survey === source.key
          ? source.rows.get(record.origin.id) || source.legacy.get(record.origin.id) : null;
        if (original && original.kind === record.kind && original.name === record.name &&
            JSON.stringify(globalGeometry(original, source.project.folderName, xy => proj4("EPSG:4326", "EPSG:3395", xy)).vertices) === JSON.stringify(record.vertices)) {
          target = original;
        } else if (global) {
          const { scope, project, vertices, crs, featureFolderId, origin, ...data } = globalMeasure(record, true);
          target = originalDrawing({ ...data, id: crypto.randomUUID(), timestamp: new Date().toISOString() });
          if (!await persist(source, target)) throw new Error("Couldn’t save to this survey.");
        }
        if (source !== book) return;
        if (!await linkDrawing(source, target, folderId)) throw new Error("Couldn’t save the Planning reference.");
      }
      if (!fromFolder || source !== book) return;
      stored = true;
      if (global) return await storeGlobal(source, record, true);
      const link = [...source.rows.values()].find(r => r.kind === "Link" && r.sourceId === record.id && r.featureFolderId === fromFolder);
      if (link) {
        await deleteDrawing(source.project, link);
        source.rows.delete(link.id);
        source.edits.set(link.id, ++source.revision);
      } else if (!await persist(source, { ...record, featureFolderId: "" }, { metadataOnly: true })) throw new Error();
      if (book === source) {
        if (toGlobal && ![...source.rows.values()].some(r => r.kind === "Link" && r.sourceId === record.id)) {
          rememberVisibility([record], false);
          visible.delete(record.id);
          if (selected === record.id) el("closeInfoPanelBtn").click();
        }
        render();
      }
    } catch (err) {
      if (book === source) await showCustomAlert(stored ? "Destination saved. Couldn’t remove the source. Both are retained." : err.message || "Save failed. Please retry.", title, "error");
    }
  }, { validate: name => featureFolderError(source, name), save: name => saveNewFeatureFolder(source, name) });
  el("wsFolder").parentElement.hidden = saveOnly;
  el("wsName").readOnly = !saveOnly;
}


/**
 * Creates a `<button type="button">` element wired to a click handler.
 * @param {string} label
 * @param {Function} action
 * @param {string} [className]
 * @returns {HTMLButtonElement}
 */
function button(label, action, className = "") {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  node.textContent = label;
  node.onclick = action;
  return node;
}

/**
 * Projects visible workspace features and active draft points onto the `#wsOverlay` SVG.
 * Caches 3D points per record and map in a WeakMap to avoid re-draping on pan/orbit, and skips shapes behind the camera.
 */
function overlay() {
  const svg = el("wsOverlay");
  const fragment = document.createDocumentFragment();
  const features = new Map();
  const highlighted = new Set();
  for (const id of visible) {
    const record = book?.measured.get(id) || book?.rows.get(id) || book?.legacy.get(id) || book?.drafts.get(id);
    if (!record) continue;
    for (const member of record.members || [record]) {
      features.set(member.id, member);
      if (id === selected) highlighted.add(member.id);
    }
  }
  for (const member of activeDraw?.points || []) features.set(member.id, member);
  for (const [id, r] of features) {
    let path = paths.get(r);
    if (!path || path.map !== state.map) {
      let points;
      if (r.kind === "Line") points = buildProfile3DPointsFromElevations(r.startPoint, r.endPoint, r.chartData.elevations);
      else if (r.kind === "Volume" || r.kind === "Roi") points = getDrapedPolygon3DPoints(r.points);
      else points = [new Vector3(r.point.x, r.point.y, r.point.z)];
      path = { map: state.map, points };
      paths.set(r, path);
    }
    const projected = path.points.map(point => projectToScreen(point));
    if (projected.some(p => p.isBehind)) continue;
    const shape = document.createElementNS(svg.namespaceURI, r.kind === "Point" ? "circle" : r.kind === "Line" ? "polyline" : "polygon");
    if (r.kind === "Point") {
      shape.setAttribute("cx", projected[0].x);
      shape.setAttribute("cy", projected[0].y);
      shape.setAttribute("r", highlighted.has(id) ? 6 : 4);
    } else {
      shape.setAttribute("points", projected.map(p => p.x.toFixed(1) + "," + p.y.toFixed(1)).join(" "));
    }
    shape.classList.toggle("selected", highlighted.has(id));
    fragment.append(shape);
    if (r.kind !== "Line" || projected.length < 2) continue;
    for (const [pos, type] of [[projected[0], "start"], [projected.at(-1), "end"]]) {
      const marker = document.createElementNS(svg.namespaceURI, "circle");
      marker.setAttribute("class", "ws-profile-" + type);
      marker.setAttribute("cx", pos.x);
      marker.setAttribute("cy", pos.y);
      marker.setAttribute("r", 5);
      fragment.append(marker);
    }
    const mid = projected[Math.floor(projected.length / 2)];
    const label = document.createElementNS(svg.namespaceURI, "text");
    label.setAttribute("class", "ws-profile-name");
    label.setAttribute("x", mid.x);
    label.setAttribute("y", mid.y);
    label.textContent = r.name;
    fragment.append(label);
  }
  svg.replaceChildren(fragment);
}

/**
 * Builds a workspace list row with selection button, save/location status, visibility toggle, and retry action if failed.
 * @param {object} r
 * @returns {HTMLDivElement}
 */
function item(r) {
  const row = document.createElement("div");
  row.className = "ws-row";
  row.classList.toggle("selected", selected === r.id);
  const pick = button("", () => select(r), "ws-pick");
  const kind = r.featureKind || r.kind;
  const icon = document.querySelector('[data-draw-kind="' + (kind === "Roi" ? "Volume" : kind) + '"] svg').cloneNode(true);
  const label = document.createElement("span");
  const name = document.createElement("span");
  setScrollableFileName(row, name, r.name);
  const job = book.jobs.get(r.id);
  pick.setAttribute("aria-label", r.name + ", " + fileTypes[kind]);
  label.append(name);
  if (job) {
    const detail = document.createElement("small");
    detail.textContent = job.failed ? "Save failed" : "Saving…";
    label.append(detail);
  }
  pick.append(icon, label);
  pick.disabled = Boolean(r.missing);
  row.append(pick);
  if (r.missing) return row;
  const check = document.createElement("input");
  check.type = "checkbox";
  check.setAttribute("aria-label", "Show " + r.name + " on map");
  check.checked = visible.has(r.id);
  check.onchange = () => {
    setVisibility(r, check.checked);
    rememberVisibility([r], check.checked);
    render();
  };
  const inspect = () => select(r);
  row.append(fileEye("planning:" + r.id, r.name, check, inspect), fileInfo(r.name, inspect));
  if (job?.failed) row.append(button("Retry", () => persist(book, job.record, job.options), "ws-link"));
  return row;
}

/**
 * Toggles map overlay visibility for a drawing or layer record.
 * Clears individual member IDs when toggling a Layer so members do not remain independently visible.
 * @param {object} record
 * @param {boolean} enabled
 */
function setVisibility(record, enabled) {
  if (record.scope === "global" && enabled) {
    try { globalMeasure(record); } catch (err) { globalStatus(err.message); return; }
  }
  if (record.kind === "Layer") {
    // Transfer individually displayed members to their layer switch.
    for (const member of record.members) visible.delete(member.id);
  }
  if (enabled) visible.add(record.id);
  else visible.delete(record.id);
}

/**
 * Returns all custom feature folders in the survey book sorted alphabetically by name.
 * @param {object} source
 * @returns {object[]}
 */
function rememberVisibility(records, enabled) {
  if (records[0]?.scope === "global") {
    for (const r of records) {
      if (enabled) book.globalPreferences.add(r.id);
      else book.globalPreferences.delete(r.id);
    }
    try { localStorage.setItem("viewer-visibility:" + globalKey(book), JSON.stringify([...book.globalPreferences])); } catch {}
    return;
  }
  for (const r of records) {
    if (enabled) book.preferences.add(r.id);
    else book.preferences.delete(r.id);
  }
  try {
    localStorage.setItem("viewer-visibility:" + book.key, JSON.stringify([...book.preferences]));
  } catch { /* Visibility still works without storage. */ }
}

function readVisibility(key) {
  try {
    return new Set(JSON.parse(localStorage.getItem("viewer-visibility:" + key) || "[]"));
  } catch {
    return new Set();
  }
}

function linkedFiles(folderId, drawings) {
  const files = new Map(drawings.filter(r => r.featureFolderId === folderId).map(r => [r.id, r]));
  for (const link of book.rows.values()) {
    if (link.kind !== "Link" || link.featureFolderId !== folderId) continue;
    const record = book.rows.get(link.sourceId) || book.legacy.get(link.sourceId);
    files.set(link.sourceId, record || { id: link.sourceId, kind: link.sourceKind, name: "Unavailable " + fileTypes[link.sourceKind].toLowerCase(), missing: true });
  }
  return [...files.values()];
}

function featureFolders(source) {
  return [...source.rows.values()].filter(r => r.kind === "Folder" && r.id !== retiredPointsFolderId).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Prompts for a folder name to create or rename a feature folder and persists it to the survey book.
 * Rejects reserved/duplicate names case-insensitively and aborts if the active survey changes mid-prompt or save.
 * @param {object} [folder]
 */
function featureFolderError(source, name, currentId) {
  if (name.length > 80) return "Use a folder name of 80 characters or fewer.";
  const folders = [globalFolder, layersFolder, ...featureFolders(source)];
  if (folders.some(r => r.id !== currentId && r.name.toLowerCase() === name.toLowerCase())) return "A folder already uses that name.";
  return "";
}

async function saveNewFeatureFolder(source, name) {
  const folder = { id: crypto.randomUUID(), kind: "Folder", timestamp: new Date().toISOString(), name };
  if (await persist(source, folder)) return folder.id;
  source.jobs.delete(folder.id);
  return null;
}

async function renameFeatureFolder(folder) {
  const source = book;
  if (!source || (folder && source.jobs.get(folder.id)?.failed === false)) return;
  const name = await showCustomPrompt("Choose a name for this folder.", folder?.name || "", folder ? "Rename folder" : "New feature folder");
  if (!name || source !== book || name === folder?.name) return;
  const status = el("wsFolderStatus");
  const error = featureFolderError(source, name, folder?.id);
  if (error) {
    status.textContent = error;
    return;
  }

  status.textContent = "Saving folder…";
  const saved = folder ? await persist(source, { ...folder, name }) : Boolean(await saveNewFeatureFolder(source, name));
  if (source !== book) return;
  status.textContent = saved ? "" : "Couldn’t save the folder. Try again.";
  if (saved && el("wsFeaturesBody").hidden) el("wsFeaturesDisclosure").click();
}

/**
 * Confirms and deletes a custom feature folder while preserving the original drawings.
 * Retains the folder on failure for retry and guards against survey switches during async deletion.
 * @param {object} folder
 */
async function removeWorkbenchEntry(folder) {
  const source = book;
  const label = folder.kind === "Folder" ? "Delete folder" : folder.kind === "Layer" ? "Delete layer" : "Remove link";
  if (source.jobs.get(folder.id)?.failed === false) return;
  const confirmed = await showCustomConfirm(
    label + ' "' + folder.name + '"? Any separately saved original files will be kept.',
    label, true
  );
  if (!confirmed || source !== book || source.jobs.get(folder.id)?.failed === false) return;

  source.jobs.set(folder.id, { record: folder, failed: false });
  const status = el("wsFolderStatus");
  status.textContent = label + "…";
  render();
  let deleted = false;
  try {
    await deleteDrawing(source.project, folder);
    source.rows.delete(folder.id);
    visible.delete(folder.id);
    source.edits.set(folder.id, ++source.revision);
    source.openFolders.delete(folder.id);
    deleted = true;
  } catch {
    // Keep the folder in the list so the operation can be retried.
  } finally {
    source.jobs.delete(folder.id);
    if (source === book) {
      status.textContent = deleted ? "" : "Couldn’t delete the folder. Try again.";
      render();
    }
  }
}

/**
 * Opens the modal drawing-type picker scoped to a specific feature folder.
 * Strips `data-draw-kind` from cloned buttons so global draw listeners do not hijack folder-scoped starts.
 * @param {object} folder
 */
async function renameWorkbenchFile(file) {
  const source = book;
  const name = await showCustomPrompt("Enter a new file name.", file.name, "Rename file");
  if (!name || name === file.name || source !== book) return;
  const status = el("wsFolderStatus");
  if (name.length > 80 || /[<>"\/\\]/.test(name)) {
    status.textContent = "Use up to 80 characters without slashes, angle brackets, or double quotes.";
    return;
  }
  if (!file.legacy) {
    const saved = await persist(source, { ...file, name }, { metadataOnly: true });
    if (source === book) status.textContent = saved ? "" : "Couldn’t rename the file. Try again.";
    return;
  }
  try {
    const updated = await renameLegacyDrawing(source.project, file, name);
    source.legacy.set(file.id, updated);
    if (source !== book) return;
    if (file.kind === "Line") window.fetchSavedReports?.();
    if (file.kind === "Volume") window.fetchSavedVolumes?.();
    if (file.kind === "Roi") window.fetchSavedRois?.();
    status.textContent = "";
    render();
  } catch {
    if (source === book) status.textContent = "Couldn’t rename the file. Try again.";
  }
}

function featureRow(file, folderId, editing) {
  const row = item(file);
  row.classList.add("ws-file-layer");
  if (!editing || folderId === layersFolder.id) return row;
  const link = [...book.rows.values()].find(r => r.kind === "Link" && r.sourceId === file.id && r.featureFolderId === folderId);
  const remove = button("", async () => {
    if (link || file.kind === "Layer") await removeWorkbenchEntry({ ...(link || file), name: file.name });
    else await persist(book, { ...originalDrawing(file), featureFolderId: "" }, { metadataOnly: Boolean(file.folder) });
  }, "ws-icon-action ws-delete");
  remove.append(el("wsCustomFolder").content.querySelector(".ws-delete svg").cloneNode(true));
  remove.title = "Remove " + file.name + " from Planning";
  remove.setAttribute("aria-label", remove.title);
  remove.disabled = book.jobs.get(link?.id || file.id)?.failed === false;
  const rename = button("", () => renameWorkbenchFile(file), "ws-icon-action");
  rename.append(el("wsCustomFolder").content.querySelector(".ws-folder-edit-actions button svg").cloneNode(true));
  rename.title = "Rename " + file.name;
  rename.setAttribute("aria-label", rename.title);
  rename.disabled = Boolean(file.missing || remove.disabled || book.jobs.get(file.id)?.failed === false);
  const move = button("↗", () => moveFile(file, folderId), "ws-icon-action");
  move.title = "Move " + file.name;
  move.setAttribute("aria-label", move.title);
  move.disabled = rename.disabled;
  if (file.scope === "global") {
    rename.onclick = () => editGlobal(file);
    remove.onclick = () => editGlobal(file, true);
    remove.title = "Delete from Global";
    remove.setAttribute("aria-label", remove.title);
  }
  row.append(rename, move, remove);
  return row;
}

async function loadLegacySources(source, ids) {
  const types = [["Line", "reports"], ["Volume", "volumes"], ["Roi", "rois"]];
  const results = await Promise.allSettled(types.filter(([, prefix]) => !ids || [...ids].some(id => id.startsWith(prefix + "/")))
    .map(([kind]) => readFiledLayerSources(source.project, kind, ids)));
  return {
    records: results.flatMap(result => result.status === "fulfilled" ? result.value : []),
    failed: results.some(result => result.status === "rejected")
  };
}

async function workbenchLinkId(folderId, sourceId) {
  // Stable key keeps simultaneous saves of the same link idempotent.
  const bytes = new TextEncoder().encode(JSON.stringify([folderId, sourceId]));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).slice(0, 16);
  hash[6] = (hash[6] & 0x0f) | 0x80;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = Array.from(hash, n => n.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

async function linkDrawing(source, record, featureFolderId) {
  const status = el("wsFolderStatus");
  const matches = r => r.kind === "Link" && r.featureFolderId === featureFolderId && r.sourceId === record.id;
  if (!source.rows.get(featureFolderId) && featureFolderId !== layersFolder.id) return;
  if ([...source.rows.values()].some(matches) || record.featureFolderId === featureFolderId) return true;
  const linkId = await workbenchLinkId(featureFolderId, record.id);
  const link = {
    id: linkId, kind: "Link", name: record.name, sourceId: record.id, sourceKind: record.kind,
    featureFolderId, timestamp: new Date().toISOString()
  };
  if (record.legacy) source.legacy.set(record.id, record);
  source.openFolders.add(featureFolderId);
  const saved = await persist(source, link);
  if (source !== book) return;
  status.textContent = saved ? "" : "Couldn’t add the file. Its original is saved. Try adding it again.";
  if (el("wsFeaturesBody").hidden) el("wsFeaturesDisclosure").click();
  if (featureFolderId === layersFolder.id && el("wsTopoList").hidden) el("wsTopoDisclosure").click();
  return saved;
}

async function drawInFeatureFolder(folder) {
  const dialog = el("wsFolderDrawDialog");
  const source = book;
  if (!source) return;
  el("wsFolderDrawTitle").textContent = folder ? "Add to " + folder.name : "Create Layer";
  const choices = [...el("workspaceDrawMenu").querySelectorAll("[data-draw-kind]")].map(original => {
    const choice = original.cloneNode(true);
    if ((!folder || folder.scope === "global") && original.dataset.drawKind !== "Point") {
      choice.lastChild.textContent = original.dataset.drawKind === "Line" ? " Lines" : " Area";
    }
    delete choice.dataset.drawKind;
    choice.onclick = () => {
      dialog.close();
      start(original.dataset.drawKind, "", undefined, folder?.id, false, folder?.scope || "planning");
    };
    return choice;
  });
  el("wsFolderDrawChoices").replaceChildren(...choices);
  const select = el("wsSavedFeatureChoice");
  const add = el("wsLinkSavedFeature");
  select.parentElement.hidden = !folder;
  add.parentElement.hidden = !folder;
  if (!folder) {
    dialog.showModal();
    return;
  }
  select.replaceChildren(new Option("Loading saved files…", ""));
  add.disabled = true;
  dialog.showModal();
  const { records, failed } = await loadLegacySources(source);
  if (source !== book || !dialog.open || el("wsFolderDrawTitle").textContent !== "Add to " + folder.name) return;
  const candidates = [...source.rows.values()].filter(r => r.kind in fileTypes).concat(records)
    .filter(r => !linkedFiles(folder.id, []).some(file => file.id === r.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  select.replaceChildren(new Option(failed ? "Some saved files could not be loaded" : "Choose a saved file", ""), ...candidates.map(r => new Option(r.name + " · " + fileTypes[r.kind], r.id)));
  select.onchange = () => { add.disabled = !select.value; };
  add.onclick = () => {
    const record = candidates.find(r => r.id === select.value);
    if (!record) return;
    dialog.close();
    if (folder.scope === "global") {
      copyGlobal(source, record, record.name).catch(err => globalStatus(err.message));
      return;
    }
    if (record.folder || record.legacy) linkDrawing(source, record, folder.id);
    else {
      const original = originalDrawing(record);
      persist(source, original, { afterSave: () => linkDrawing(source, original, folder.id) });
    }
  };
}

/**
 * Renders collapsible custom feature folder cards with tri-state visibility checkboxes and edit/draw controls.
 * @param {object[]} folders
 * @param {object[]} drawings
 */
function renderFeatureFolders(folders, drawings) {
  const template = el("wsCustomFolder");
  const [shared, ...custom] = [globalFolder, ...folders].map(folder => {
    const global = folder === globalFolder;
    const row = template.content.firstElementChild.cloneNode(true);
    const files = global ? [...book.global.values()] : linkedFiles(folder.id, drawings);
    const header = row.querySelector(".ws-card-header");
    const body = row.querySelector(".ws-card-body");
    const add = header.querySelector(".ws-add-icon");
    const expand = header.querySelector(".ws-expand-icon");
    const check = header.querySelector("input");
    const [rename, remove] = row.querySelectorAll(".ws-folder-edit-actions button");
    const actions = row.querySelector(".ws-folder-edit-actions");
    const job = book.jobs.get(folder.id);
    const busy = job?.failed === false;
    const shown = files.filter(r => visible.has(r.id)).length;

    header.querySelector("h3 span").textContent = folder.name;
    header.querySelector("h3").title = folder.name;
    body.id = "ws-folder-" + folder.id;
    expand.setAttribute("aria-controls", body.id);
    for (const [control, label] of [[add, "Draw in "], [expand, "Expand or collapse "], [check, "Show all in "]]) {
      control.setAttribute("aria-label", label + folder.name);
      control.title = label + folder.name;
    }

    const editing = Boolean(book.editFeatures);
    body.append(...files.map(file => featureRow(file, folder.id, editing)));
    if (!files.length) {
      const empty = document.createElement("small");
      empty.textContent = "No saved drawings.";
      body.append(empty);
    }

    body.hidden = !book.openFolders.has(folder.id);
    if (global) actions.remove();
    else actions.hidden = !editing;
    expand.setAttribute("aria-expanded", String(!body.hidden));
    check.disabled = !files.length;
    check.checked = shown > 0 && shown === files.length;
    check.indeterminate = shown > 0 && shown < files.length;
    rename.disabled = remove.disabled = add.disabled = busy;
    check.onchange = () => {
      const available = files.filter(file => !file.missing);
      for (const file of available) setVisibility(file, check.checked);
      rememberVisibility(available, check.checked);
      render();
    };
    add.onclick = () => drawInFeatureFolder(folder);
    expand.onclick = () => {
      body.hidden = !body.hidden;
      if (body.hidden) book.openFolders.delete(folder.id);
      else book.openFolders.add(folder.id);
      expand.setAttribute("aria-expanded", String(!body.hidden));
    };
    if (!global) {
      rename.onclick = () => renameFeatureFolder(folder);
      remove.onclick = () => removeWorkbenchEntry(folder);
    }
    return row;
  });
  el("wsGlobalFolder").replaceChildren(shared);
  el("wsCustomFolders").replaceChildren(...custom);
}

/**
 * Opens the folder picker dialog to assign or move a drawing into a custom feature folder.
 * Locks the name input to read-only for already-filed drawings so only their folder assignment changes.
 * @param {object} record
 */
function originalDrawing(record) {
  if (record.folder || record.legacy) return record;
  const folder = record.kind === "Point" ? "Points" : record.kind === "Roi" ? "ROIs" : "General";
  return { ...record, folder };
}

function chooseFeatureFolder(record) {
  const source = book;
  const select = el("wsFolder");
  select.replaceChildren(...[globalFolder, layersFolder, ...featureFolders(source)].map(folder => new Option(folder.name, folder.id)), new Option("＋ New folder", ""));
  const preferredId = record.featureFolderId || preferredDestinations.get(record)?.featureFolderId;
  select.value = source.rows.get(preferredId)?.kind === "Folder" ? preferredId : layersFolder.id;
  const filed = Boolean(record.folder || record.legacy);
  const drawingName = filed ? record.name : el("wsPointName").value.trim() || record.name;
  openFolderPicker(drawingName, filed ? "Add to Planning" : "Save to Planning", filed ? "Add" : "Save", async (name, featureFolderId) => {
    if (book !== source) return;
    if (featureFolderId === globalFolder.id) {
      try { await copyGlobal(source, record, name); }
      catch (err) { await showCustomAlert(err.message, "Save to Global", "error"); }
      return;
    }
    const original = filed ? record : originalDrawing({ ...record, name });
    if (filed) await linkDrawing(source, original, featureFolderId);
    else await persist(source, original, { afterSave: () => linkDrawing(source, original, featureFolderId) });
  }, { validate: name => featureFolderError(source, name), save: name => saveNewFeatureFolder(source, name) });
  el("wsName").readOnly = filed;
}

/**
 * Re-renders workspace folder lists, info-panel actions, and the SVG overlay.
 */
function layerFiles() {
  const rows = [...book.rows.values()];
  return [...rows.filter(r => r.kind === "Layer"), ...linkedFiles(layersFolder.id, rows)].filter(r => !r.missing);
}

function render() {
  if (!book) return;
  const records = [...book.rows.values()].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  const layers = records.filter(r => r.kind === "Layer");
  const drawings = records.filter(r => r.kind in fileTypes);
  renderFeatureFolders(featureFolders(book), drawings);
  const named = [...layers, ...linkedFiles(layersFolder.id, drawings)];
  el("wsNamedLayers").replaceChildren(...named.map(file => featureRow(file, layersFolder.id, book.editFeatures)));
  reflectLayers?.();
  refreshNavigation();
  el("wsLoadStatus").textContent = book.status || "";
  const record = book.measured.get(selected) || book.rows.get(selected) || book.legacy.get(selected) || book.drafts.get(selected);
  if (record && state.activeInfoTool === "WORKSPACE") {
    if (record.kind === "Layer") layerActions(record);
    else renderInfoAction(record);
  }
  overlay();
}

/**
 * Fetches saved drawings for the active survey and reconciles them with local state.
 * Uses `loadVersion` and per-record revision tracking to drop stale responses and preserve in-flight jobs or newer local edits.
 */
async function refresh() {
  const source = book;
  if (!source) return;
  const version = ++loadVersion;
  const start = source.revision;
  source.status = "Loading drawings…";
  render();
  try {
    const records = await readDrawings(source.project);
    const folderIds = new Set(records.filter(r => r.kind === "Folder").map(r => r.id));
    folderIds.add(layersFolder.id);
    const legacyIds = new Set(records.filter(r => r.kind === "Link" && folderIds.has(r.featureFolderId) && r.sourceId.includes("/")).map(r => r.sourceId));
    const legacy = await loadLegacySources(source, legacyIds);
    if (version !== loadVersion || source !== book) return;
    const rows = new Map(records.map(r => [r.id, r]));
    for (const [id, revision] of source.edits) {
      if (revision > start && !source.rows.has(id)) rows.delete(id);
    }
    for (const [id, r] of source.rows) {
      if (source.jobs.has(id) || (source.edits.get(id) || 0) > start) rows.set(id, r);
    }
    source.rows = rows;
    if (!legacy.failed) source.legacy = new Map(legacy.records.map(r => [r.id, r]));
    else for (const record of legacy.records) source.legacy.set(record.id, record);
    source.status = legacy.failed ? "Some linked files could not be refreshed." : "";
    if (selected && !source.global.has(selected) && !rows.has(selected) && !source.legacy.has(selected) && !source.drafts.has(selected)) {
      selected = null;
      if (state.activeInfoTool === "WORKSPACE") el("unifiedInfoPanel").classList.add("hidden");
    }
  } catch {
    if (version !== loadVersion || source !== book) return;
    source.status = "Couldn’t load drawings. Reopen Workbench to retry.";
  }
  render();
}

/**
 * Writes a drawing or folder record to storage while tracking job state and monotonic edit revisions.
 * Deduplicates concurrent saves for the same ID and keeps failed jobs marked so users can retry without data loss.
 * @param {object} source
 * @param {object} record
 * @param {object} [options]
 * @returns {Promise<boolean|undefined>}
 */
async function persist(source, record, options) {
  if (source.jobs.has(record.id) && !source.jobs.get(record.id).failed) return;
  source.jobs.set(record.id, { record, options, failed: false });
  if (source === book) render();
  try {
    await writeDrawing(source.project, record, options);
    source.jobs.delete(record.id);
    source.edits.set(record.id, ++source.revision);
    source.rows.set(record.id, record);
    source.drafts.delete(record.id);
    if (source === book && record.folder) {
      if (record.kind === "Line") window.fetchSavedReports?.();
      if (record.kind === "Volume") window.fetchSavedVolumes?.();
      if (record.kind === "Roi") window.fetchSavedRois?.();
    }
  } catch {
    source.jobs.set(record.id, { record, options, failed: true });
  }
  if (source === book) render();
  const saved = !source.jobs.has(record.id);
  if (saved && options?.afterSave) await options.afterSave();
  return saved;
}

/**
 * Populates the info panel save/filing controls for the currently selected drawing record.
 * @param {object} r
 */
function renderInfoAction(r) {
  const box = el("wsInfoAction");
  el("unifiedInfoTitle").textContent = r.name;
  const job = book.jobs.get(r.id);
  const destination = preferredDestinations.get(r);
  const nameField = el("wsPointName").parentElement;
  if (r.scope === "global") {
    nameField.hidden = true;
    box.textContent = "Global · Current survey" + (Number.isFinite(r.referenceElevation) ? " · Base " + r.referenceElevation.toFixed(2) + " m" : "");
    return;
  }
  nameField.hidden = Boolean(r.folder || r.legacy);
  if (job) {
    box.replaceChildren(job.failed ? button("Retry save", () => persist(book, job.record, job.options), "ws-link") : "Saving…");
  } else if (r.folder || r.legacy) {
    box.textContent = r.kind === "Point" ? "Saved" : "Saved in " + destinations[r.kind] + (r.folder && r.kind !== "Roi" ? " / " + r.folder : "");
  } else {
    const source = book;
    const input = el("wsPointName");
    /** Resolves the trimmed drawing name from the input field, falling back to the record name. */
    const name = () => input.value.trim() || r.name;
    const saveToFolder = () => {
      if (r.kind === "Roi") {
        persist(source, { ...r, name: name(), folder: "ROIs" });
      } else if (destination?.direct && destination.folder) {
        if (/[<>"\/\\]/.test(name())) {
          input.setCustomValidity("Use a name without slashes, angle brackets, or double quotes.");
          input.reportValidity();
          return;
        }
        persist(source, { ...r, name: name(), folder: destination.folder });
      } else {
        chooseFolder(r.kind, name(), destination?.folder, (title, folder) => {
          persist(source, { ...r, name: title, folder });
        });
      }
    };

    box.replaceChildren();
    if (r.kind !== "Point" && !destination?.section) {
      box.append(button("Save to " + destinations[r.kind], saveToFolder, "ws-primary"));
    }
  }
  if (!job && !destination?.direct && destination?.section !== "global") {
    box.append(button(r.folder || r.legacy ? "Add to Planning" : "Save to Planning", () => chooseFeatureFolder(r), r.kind === "Point" ? "ws-primary" : "ws-link"));
  }
  if (!job && !destination?.direct && destination?.section !== "planning") box.append(button("Save to Global", () => moveFile(r, null, true), "ws-link"));
}

/**
 * Derives or looks up the standalone drawing record linked to a Layer.
 * Rewrites byte 14 of UUIDv4 layer IDs to `8` (UUIDv8) so the linked file gets a distinct deterministic ID without colliding with the layer.
 * @param {object} layer
 * @returns {object}
 */
function layerDrawing(layer) {
  // Existing layers use UUIDv4 keys. Reserve the v8 variant for their linked file.
  const id = layer.drawingId || layer.id.slice(0, 14) + "8" + layer.id.slice(15);
  const saved = book.rows.get(id);
  if (saved) return saved;
  return { ...layer.members[0], id, name: layer.name, folder: "", timestamp: layer.timestamp,
    ...(layer.featureKind === "Point" && layer.members.length > 1 ? { members: layer.members } : {}) };
}

/**
 * Renders info-panel filing actions and optional volume calculation controls for a selected Layer.
 * @param {object} layer
 */
function layerActions(layer) {
  const box = el("wsInfoAction");
  const job = book.jobs.get(layer.id);
  // A layer stays independently toggleable when its geometry is filed.
  const drawing = layerDrawing(layer);
  renderInfoAction(drawing);
  el("unifiedInfoTitle").textContent = layer.name;
  if (job) box.append(job.failed ? button("Retry saving layer", () => persist(book, layer)) : "Saving layer…");
  if (layer.featureKind !== "Volume") return;
  box.append(button("Calculate volume", () => {
    const result = el("wsLayerResult");
    try {
      const { referenceElevation, cutVolume, fillVolume } = primaryGroundVolume(layer.members[0]);
      /** Formats a numeric metric with up to two fractional digits. */
      const fmt = n => n.toLocaleString(undefined, { maximumFractionDigits: 2 });
      result.textContent = "Cut " + fmt(cutVolume) + " m³ · Fill " + fmt(fillVolume) + " m³ · Ground reference " + fmt(referenceElevation) + " m";
    } catch (error) {
      result.textContent = error.message;
    }
  }, "ws-primary"));
}

function renderVolumeFootprint(record) {
  const figure = el("wsVolumeFootprint");
  figure.hidden = true;
  if (record.kind !== "Volume" || !Array.isArray(record.points)) return;

  const points = record.points.map(point => point?.coord || point)
    .filter(point => Number.isFinite(point?.x) && Number.isFinite(point?.y));
  if (points.length < 3) return;

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }

  const { width, height } = figure.querySelector("svg").viewBox.baseVal;
  const padding = 12;
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (!spanX || !spanY) return;

  const scale = Math.min((width - 2 * padding) / spanX, (height - 2 * padding) / spanY);
  const left = (width - spanX * scale) / 2;
  const top = (height - spanY * scale) / 2;
  const vertices = points.map(({ x, y }) => {
    const previewX = left + (x - minX) * scale;
    const previewY = top + (maxY - y) * scale;
    return previewX.toFixed(2) + "," + previewY.toFixed(2);
  });
  figure.querySelector("polygon").setAttribute("points", vertices.join(" "));
  figure.hidden = false;
}

/**
 * Selects a drawing or layer, displays its metrics and chart/info panel, and enables its map overlay.
 * Discards any previously selected unsaved draft unless a save job is in flight.
 * @param {object} record
 */
function select(record) {
  if (record.scope === "global") {
    try {
      record = globalMeasure(book.global.get(record.id), true);
      globalStatus("");
      rememberVisibility([record], true);
    } catch (err) {
      globalStatus(err.message);
      return;
    }
  }
  if (activeDraw) clearAllLeftPanelState();
  const layer = record.kind === "Layer" ? record : null;
  const r = layer ? layer.members[0] : record;
  if (selected !== record.id && book.drafts.has(selected) && !book.jobs.has(selected)) {
    visible.delete(selected);
    book.drafts.delete(selected);
  }
  selected = record.id;
  if (record.scope === "global") visible.add(record.id);
  else setVisibility(record, true);
  showUnifiedInfoPanel("WORKSPACE", record.name, null);
  if (!book.drafts.has(record.id)) fileFocus("planning:" + record.id);
  el("wsLayerResult").textContent = "";
  renderVolumeFootprint(r);
  const group = layer?.featureKind === "Point" ? layer.members : r.members;
  const fields = group
    ? group.map((p, i) => [p.name || "Point " + (i + 1), p.lat.toFixed(6) + "°, " + p.lon.toFixed(6) + "°" + (r.scope === "global" ? " · " + p.elevation.toFixed(2) + " m" : "")])
    : r.kind === "Point" ? [
    ["Latitude", r.lat.toFixed(6) + "°"], ["Longitude", r.lon.toFixed(6) + "°"], ["Elevation", (r.elevation ?? r.point.z).toFixed(2) + " m"]
  ] : r.kind === "Line" ? [
    ["Horizontal distance", r.chartData.totalDist.toFixed(2) + " m"], ["Surface distance", r.chartData.surfDist.toFixed(2) + " m"],
    ["Elevation change", r.chartData.elevChange.toFixed(2) + " m"]
  ] : r.kind === "Roi" ? [["Area", r.area2D ?? r.area], ["Perimeter", r.perimeter], ["Vertices", r.points.length]] : [["Area", r.area2D], ["Perimeter", r.perimeter], ["Cut", r.cutVolume], ["Fill", r.fillVolume], ["Net volume", r.netVolume]];
  el("wsMetrics").replaceChildren(...fields.flatMap(([label, value]) => {
    const term = document.createElement("dt"), desc = document.createElement("dd");
    term.textContent = label;
    desc.textContent = value;
    return [term, desc];
  }));
  if (r.kind === "Line") {
    el("wsMetrics").replaceChildren();
    const chart = r.chartData;
    state.currentProfileData = chart.currentProfileData;
    state.measureStartPoint = new Vector3(r.startPoint.x, r.startPoint.y, r.startPoint.z);
    state.measureEndPoint = new Vector3(r.endPoint.x, r.endPoint.y, r.endPoint.z);
    el("infoViewProfile").classList.remove("hidden");
    el("elevationMiniContainer").classList.remove("hidden");
    el("profileComparisonMetrics").classList.add("hidden");
    el("btnSaveFromInfoProfile").style.display = "none";
    ["profileHoriz", "profile3D", "profileVert"].forEach((id, index) => {
      el(id).textContent = fields[index][1];
    });
    initCharts();
    if (state.miniChart) {
      state.miniChart.data.labels = chart.distances;
      state.miniChart.data.datasets.splice(1);
      state.miniChart.data.datasets[0].data = chart.elevations;
      state.miniChart.resize();
      state.miniChart.update("none");
    }
  }
  if (layer) el("wsPointName").parentElement.hidden = true;
  el("wsPointName").value = layer ? layerDrawing(layer).name : r.name;
  render();
}

/**
 * Generates the next unused sequential default name (e.g. `"Point 1"`) for a drawing kind.
 * @param {string} kind
 * @returns {string}
 */
function defaultName(kind) {
  const names = new Set([...(book?.rows.values() || [])].map(r => r.name));
  let n = 1;
  while (names.has(kind + " " + n)) n++;
  return kind + " " + n;
}

/**
 * Populates the folder dropdown from known and existing survey folders and opens the folder picker dialog.
 * @param {string} kind
 * @param {string} name
 * @param {string} preferredFolder
 * @param {Function} action
 */
function chooseFolder(kind, name, preferredFolder, action) {
  const select = el("wsFolder");
  const known = kind === "Line" ? state.knownProfileFolders : state.knownVolumeFolders;
  const folders = new Set([...known, ...[...book.rows.values()].filter(r => r.kind === kind && r.folder).map(r => r.folder)]);
  select.replaceChildren(...[...folders].sort().map(f => new Option(f, f)), new Option("＋ New folder", ""));
  if (preferredFolder && folders.has(preferredFolder)) select.value = preferredFolder;
  openFolderPicker(name, "Save to " + destinations[kind], "Save", action);
}

/**
 * Resets validation state and opens `#wsFileDialog` with the given title, default name, and submit callback.
 * @param {string} name
 * @param {string} title
 * @param {string} confirmText
 * @param {Function} action
 */
function openFolderPicker(name, title, confirmText, action, createFolder) {
  el("wsFolder").parentElement.hidden = false;
  el("wsNewFolder").value = "";
  el("wsName").value = name;
  el("wsName").readOnly = false;
  el("wsDialogTitle").textContent = title;
  el("wsConfirm").textContent = confirmText;
  el("wsConfirm").disabled = false;
  el("wsFileStatus").textContent = "";
  el("wsFileDialog").querySelectorAll("input").forEach(input => input.setCustomValidity(""));
  el("wsFolder").onchange();
  dialogAction = action;
  dialogCreateFolder = createFolder;
  el("wsFileDialog").showModal();
}

/**
 * Clears active workspace drawing state, hides drawing tools, and refreshes the overlay.
 */
function resetDrawing() {
  if (activeDraw?.kind === "Point" && activeDraw.points.length && state.activeInfoTool === "WORKSPACE") {
    el("unifiedInfoPanel").classList.add("hidden");
  }
  activeDraw = null;
  state.workspaceDrawingKind = null;
  el("wsDrawingTools").hidden = true;
  overlay();
}

/**
 * Enters workspace drawing mode for a Point, Line, or Volume, optionally targeting a folder or new layer.
 * @param {string} kind
 * @param {string} [folder]
 * @param {string} [name]
 * @param {string} [featureFolderId]
 */
function start(kind, folder = "", name = defaultName(kind), featureFolderId = "", direct = false, section = "") {
  if (!state.map || !book) return;
  el("workspaceDrawMenu").open = false;
  if (kind === "Point") {
    clearAllLeftPanelState();
    state.measureMode = "POINT";
    state.measureState = "SELECTING_POINT";
    state.controls.enabled = false;
    document.body.classList.add("roi-selecting");
  } else {
    el(nativeTool[kind]).click();
  }
  activeDraw = { kind, folder, name, source: book, featureFolderId, direct, section, points: [] };
  state.workspaceDrawingKind = kind;
  el("wsDrawingTools").hidden = false;
  const hint = kind === "Line" ? "Click the start point, then click the end point." :
    kind === "Point" ? "Click to add points, then select Save to Planning." : "Click to place corners. Double-click the last one to finish.";
  el("wsDrawingHint").textContent = hint;
  setLiveGuidance(null, hint);
  el("wsFinish").textContent = "Finish";
  el("wsFinish").hidden = kind !== "Volume";
  overlay();
}

/**
 * Completes an active workspace drawing, creating a layer or staging/persisting the resulting record and selecting it.
 * @param {object} record
 */
function finishDrawing(record) {
  const { folder, featureFolderId, direct, source } = activeDraw;
  const { section } = activeDraw;
  el("wsCancel").click();
  preferredDestinations.set(record, { folder, featureFolderId, direct, section });
  source.drafts.set(record.id, record);
  select(record);
}

function showPointDraft(draw) {
  const { points, name } = draw;
  const input = el("wsPointName");
  const metrics = el("wsMetrics");
  if (points.length === 1) {
    selected = null;
    showUnifiedInfoPanel("WORKSPACE", name, null);
    input.parentElement.hidden = false;
    input.value = name;
    el("wsLayerResult").textContent = "";
    el("wsVolumeFootprint").hidden = true;
    metrics.replaceChildren();
    const finish = global => {
      if (activeDraw !== draw) return;
      const record = { ...points[0], name: input.value.trim() || name };
      if (points.length > 1) {
        record.id = crypto.randomUUID();
        record.members = points.slice();
      }
      finishDrawing(record);
      if (global) moveFile(record, null, true);
      else chooseFeatureFolder(record);
    };
    const saveGlobal = button("Save to Global", () => finish(true), "ws-link");
    el("wsInfoAction").replaceChildren();
    if (draw.section !== "planning") el("wsInfoAction").append(saveGlobal);
    if (draw.section !== "global") {
      el("wsInfoAction").prepend(button("Save to Planning", () => finish(false), "ws-link"));
    }
  }
  const point = points.at(-1);
  const label = document.createElement("dt");
  const coords = document.createElement("dd");
  label.textContent = point.name;
  coords.textContent = point.lat.toFixed(6) + "°, " + point.lon.toFixed(6) + "°";
  metrics.append(label, coords);
  metrics.scrollTop = metrics.scrollHeight;
}

function fileRoi(global = false) {
  if (!book) return;
  const control = el("wsFileRoi");
  const data = state.activeToolSaveData || {};
  const saved = control.dataset.saved === "true" ? state.currentViewingFeature : null;
  const fileName = saved?.file?.fileName;
  const type = state.activeInfoTool;
  const bounds = data.bounds || (type === "BOX_ROI" ? window._lastBoxRoiBounds : null);
  const points = bounds ? [
    { x: bounds.minX, y: bounds.minY, z: 0 }, { x: bounds.maxX, y: bounds.minY, z: 0 },
    { x: bounds.maxX, y: bounds.maxY, z: 0 }, { x: bounds.minX, y: bounds.maxY, z: 0 }
  ] : (data.points || state.roiPolyPoints || []).map(p => {
    const { x, y, z } = p.coord || p;
    return { x, y, z: z || 0 };
  });
  if (points.length < 3) return;

  const legacy = Boolean(fileName && !isDrawingFile(fileName));
  const id = legacy ? "rois/" + fileName : fileName ? fileName.slice(8, -5) : crypto.randomUUID();
  const record = book.rows.get(id) || {
    id, kind: "Roi", name: saved?.name || defaultName("Roi"), timestamp: new Date().toISOString(),
    legacy, folder: fileName ? "ROIs" : "", roiType: type, bounds, points,
    area2D: data.area2D ?? data.area ?? 0, perimeter: data.perimeter ?? data.perim ?? 0
  };
  if (legacy) book.legacy.set(id, record);
  else if (!book.rows.has(id)) book.drafts.set(id, record);
  select(record);
  if (global) moveFile(record, null, true);
  else chooseFeatureFolder(record);
}

/**
 * Initializes the Workspace UI, topography integration, layer dialog, and all survey/drawing event listeners.
 */
export function initWorkspace() {
  initFileNavigation();
  reflectLayers = initTopography(
    () => book ? layerFiles().map(r => ({ enabled: visible.has(r.id) })) : [],
    enabled => {
      const files = layerFiles();
      for (const file of files) setVisibility(file, enabled);
      rememberVisibility(files, enabled);
      render();
    }
  );
  document.addEventListener("topography-info", ({ detail }) => {
    if (activeDraw) clearAllLeftPanelState();
    document.dispatchEvent(new Event("workspace-deselect"));
    showUnifiedInfoPanel("WORKSPACE", detail.name, null);
    el("wsPointName").parentElement.hidden = true;
    el("wsInfoAction").replaceChildren();
    el("wsVolumeFootprint").hidden = true;
    el("wsMetrics").replaceChildren();
    el("wsLayerResult").textContent = detail.count ? "Topography · " + detail.count + " features" : "Topography";
    fileFocus(detail.key);
  });
  el("wsAddLayer").onclick = () => drawInFeatureFolder(layersFolder);
  el("wsCreateLayer").onclick = () => drawInFeatureFolder();
  el("wsFileRoi").onclick = () => fileRoi();
  el("wsGlobalRoi").onclick = () => fileRoi(true);
  document.addEventListener("workspace-move", ({ detail }) => {
    if (!book) return;
    const { kind, file, metadata, name } = detail;
    if (!file || !metadata) return;
    const legacy = !isDrawingFile(file.fileName);
    const id = legacy ? (kind === "Line" ? "reports/" : "volumes/") + file.fileName : file.fileName.slice(8,-5);
    moveFile(book.rows.get(id) || { ...metadata, id, kind, name, legacy });
  });
  document.addEventListener("workspace-map", ({ detail }) => {
    if (!book || state.map !== detail.map) return;
    book.map = detail.map;
    book.measured.clear();
    restoreGlobal(book);
  });
  const menu = el("workspaceDrawMenu");
  document.addEventListener("pointerdown", e => {
    if (menu.open && !menu.contains(e.target)) menu.open = false;
  });
  menu.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      e.stopPropagation();
      menu.open = false;
      menu.querySelector("summary").focus();
    }
  });
  document.addEventListener("workspace-survey", () => {
    const p = state.activeProject;
    const key = JSON.stringify([p.folderName, p.workspaceSurveyId || p.surveyId]);
    if (book?.key === key) return;
    if (book?.global.has(selected)) el("closeInfoPanelBtn").click();
    resetDrawing();
    for (const id of ["wsFileDialog", "wsFolderDrawDialog"]) if (el(id).open) el(id).close();
    el("wsFolderStatus").textContent = "";
    visible.clear();
    selected = null;
    if (!books.has(key)) books.set(key, { key, project: p, rows: new Map(), legacy: new Map(), preferences: readVisibility(key), drafts: new Map(), openFolders: new Set(), jobs: new Map(), edits: new Map(), revision: 0 });
    book = books.get(key);
    Object.assign(book, { project: p, global: new Map(), measured: new Map(), globalReady: false,
      map: null, globalVersion: (book.globalVersion || 0) + 1 });
    book.globalPreferences = readVisibility(globalKey(book));
    globalStatus("Loading Global…");
    loadGlobal(book);
    for (const id of book.preferences) visible.add(id);
    el("wsManageFeatures").setAttribute("aria-pressed", String(Boolean(book.editFeatures)));
    refresh();
  });
  el("wsPointName").oninput = e => e.target.setCustomValidity("");
  el("wsAddFolder").onclick = () => renameFeatureFolder();
  el("wsManageFeatures").onclick = e => {
    if (!book) return;
    book.editFeatures = !book.editFeatures;
    e.currentTarget.setAttribute("aria-pressed", String(book.editFeatures));
    if (el("wsFeaturesBody").hidden) el("wsFeaturesDisclosure").click();
    render();
  };
  document.querySelector('[data-target="panel-features"]')?.addEventListener("click", () => {
    if (!el("flyoutPanel")?.classList.contains("closed") && el("panel-features")?.classList.contains("active")) {
      loadGlobal(book);
      refresh();
    }
  });
  document.addEventListener("workspace-sync", () => {
    if (book) refresh();
  });
  document.addEventListener("workspace-deselect", () => {
    if (activeDraw?.kind === "Point" && activeDraw.points.length) el("wsCancel").click();
    if (selected === null) return;
    if (book?.drafts.has(selected) && !book.jobs.has(selected)) {
      visible.delete(selected);
      book.drafts.delete(selected);
    }
    selected = null;
    render();
  });
  document.querySelectorAll("[data-draw-kind]").forEach(b => b.onclick = () => start(b.dataset.drawKind));
  document.addEventListener("workspace-draw", e => start(e.detail.kind, e.detail.folder, undefined, "", true));
  document.addEventListener("workspace-cancel", resetDrawing);
  document.addEventListener("workspace-finished", e => {
    if (!activeDraw || activeDraw.kind !== e.detail || activeDraw.source !== book) return;
    e.preventDefault();
    const { kind, name, folder, points } = activeDraw;
    if (kind === "Point") {
      points.push(captureDrawing(kind, "Point " + (points.length + 1), folder));
      state.measureState = "SELECTING_POINT";
      state.controls.enabled = false;
      document.body.classList.add("roi-selecting");
      showPointDraft(activeDraw);
      overlay();
      return;
    }
    finishDrawing(captureDrawing(kind, name, ""));
  });
  for (const [kind, id] of Object.entries(nativeTool)) {
    el(id).addEventListener("click", e => {
      if (!e.isTrusted || !book) return;
      e.stopImmediatePropagation();
      start(kind, "", undefined, "", true);
    }, true);
  }
  el("wsFolder").onchange = () => {
    const creating = !el("wsFolder").value;
    el("wsNewFolderRow").hidden = !creating;
    el("wsNewFolder").required = creating;
  };
  el("wsFileDialog").querySelector("form").onsubmit = async e => {
    if (e.submitter?.value === "cancel") return;
    e.preventDefault();
    const action = dialogAction;
    const name = el("wsName").value.trim();
    let folder = el("wsFolder").value || el("wsNewFolder").value.trim();
    for (const [value, input] of [[name, el("wsName")], [folder, el("wsFolder").value ? el("wsFolder") : el("wsNewFolder")]]) {
      if (!value || (!input.readOnly && /[<>"/\\]/.test(value))) {
        input.setCustomValidity("Use a name without slashes, angle brackets, or double quotes.");
        input.reportValidity();
        return;
      }
    }
    const dialog = el("wsFileDialog");
    if (!el("wsFolder").value && dialogCreateFolder) {
      const error = dialogCreateFolder.validate(folder);
      if (error) {
        el("wsNewFolder").setCustomValidity(error);
        el("wsNewFolder").reportValidity();
        return;
      }
      const confirm = el("wsConfirm");
      confirm.disabled = true;
      el("wsFileStatus").textContent = "Creating folder…";
      folder = await dialogCreateFolder.save(folder);
      if (!dialog.open || action !== dialogAction) return;
      confirm.disabled = false;
      if (!folder) {
        el("wsFileStatus").textContent = "Couldn’t create the folder. Try again.";
        return;
      }
    }
    dialog.close();
    await action(name, folder);
  };
  el("wsFileDialog").oninput = e => e.target.setCustomValidity?.("");
  el("wsFinish").onclick = () => {
    if (!activeDraw) return;
    if (activeDraw.kind === "Volume") el("btnFinishVolume").click();
  };
  el("wsCancel").onclick = () => {
    clearAllLeftPanelState();
    state.measureMode = "NONE";
    state.measureState = "IDLE";
    state.controls.enabled = true;
    document.body.classList.remove("roi-selecting");
    setLiveGuidance(null, null);
  };
  state.controls?.addEventListener("change", overlay);
  window.addEventListener("resize", overlay);
}

