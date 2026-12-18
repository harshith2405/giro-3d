import { state } from "../core/state.js";

let currentKey;
const actions = new WeakMap();

export function fileEye(key, name, check, inspect) {
  const eye = document.createElement("label");
  eye.className = "file-eye";
  eye.dataset.fileKey = key;
  check.setAttribute("aria-label", "Show " + name + " on map");
  eye.title = "Toggle visibility of " + name;
  eye.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="eye-slash" d="M3 3l18 18"/></svg>';
  eye.prepend(check);
  eye.onclick = e => e.stopPropagation();
  actions.set(eye, inspect);
  return eye;
}

export function fileInfo(name, inspect) {
  const info = document.createElement("button");
  info.type = "button";
  info.className = "btn-row-info-trigger";
  info.title = "Information for " + name;
  info.setAttribute("aria-label", info.title);
  info.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 16v-5M12 7v2"/></svg>';
  info.onclick = inspect;
  return info;
}

function visibleFiles() {
  const files = new Map();
  for (const input of document.querySelectorAll(".file-eye > input:checked")) {
    const eye = input.parentElement;
    files.set(eye.dataset.fileKey, actions.get(eye));
  }
  return files;
}

export function fileFocus(key) {
  currentKey = key;
  refreshNavigation();
}

export function refreshNavigation() {
  const nav = document.getElementById("fileNavigation");
  if (!nav) return;
  const files = visibleFiles();
  nav.hidden = !files.has(currentKey) || files.size < 2;
  if (nav.hidden) return;
  nav.querySelectorAll("button").forEach((btn, i) => {
    btn.onclick = () => {
      const keys = [...files.keys()];
      const next = (keys.indexOf(currentKey) + (i ? 1 : -1) + keys.length) % keys.length;
      files.get(keys[next])();
    };
  });
}

// A visibility change can remove the file currently being inspected.
// Wait until folder and individual handlers have reconciled both lists.
export function initFileNavigation() {
  document.getElementById("closeInfoPanelBtn").addEventListener("click", () => fileFocus(null));
  document.addEventListener("change", e => {
    if (!currentKey || !e.target.matches(".file-eye input, .folder-header input, .ws-card-header input, #toggleViewAllReports, #toggleViewAllVolumes")) return;
    queueMicrotask(() => {
      if (!currentKey || document.getElementById("unifiedInfoPanel").classList.contains("hidden")) return;
      const files = visibleFiles();
      if (files.has(currentKey)) return;
      if (files.size) files.values().next().value();
      else document.getElementById("closeInfoPanelBtn").click();
    });
  }, true);
}

export function syncSavedEyes() {
  for (const [type, map, suffix] of [
    ["PROFILE", state.multiSelectedReportsMap, "Reports"],
    ["VOLUME", state.multiSelectedVolumesMap, "Volumes"]
  ]) {
    const inputs = document.querySelectorAll('.file-eye[data-kind="' + type + '"] input');
    const folders = new Set();
    for (const input of inputs) {
      input.checked = map.has(input.parentElement.dataset.id);
      input.closest(".saved-report-item")?.classList.toggle("selected-item", input.checked);
      folders.add(input.closest(".folder-group"));
    }
    const sync = (box, list) => {
      if (!box || !list.length) return;
      const count = [...list].filter(input => input.checked).length;
      box.checked = count === list.length;
      box.indeterminate = count > 0 && count < list.length;
    };
    for (const folder of folders) {
      if (folder) sync(folder.querySelector(".folder-header input"), folder.querySelectorAll(".file-eye input"));
    }
    sync(document.getElementById("toggleViewAll" + suffix), inputs);
  }
  refreshNavigation();
}

export function bindSavedEye(item, type, id, entry, inspect, redraw) {
  const info = item.querySelector(".btn-row-info-trigger");
  const map = type === "PROFILE" ? state.multiSelectedReportsMap : state.multiSelectedVolumesMap;
  const check = document.createElement("input");
  check.type = "checkbox";
  const eye = fileEye(type + ":" + id, entry.name, check, inspect);
  eye.dataset.kind = type;
  eye.dataset.id = id;
  const move = document.createElement("button");
  move.type = "button";
  move.className = "ws-icon-action move-saved-file";
  move.title = "Add to Planning";
  move.setAttribute("aria-label", move.title);
  move.textContent = "↗";
  move.style.display = (type === "PROFILE" ? state.isProfilesEditMode : state.isVolumesEditMode) ? "inline-flex" : "none";
  move.onclick = () => document.dispatchEvent(new CustomEvent("workspace-move", {
    detail: { ...entry, kind: type === "PROFILE" ? "Line" : "Volume" }
  }));
  info.before(move, eye);
  info.title = "Information for " + entry.name;
  info.setAttribute("aria-label", info.title);
  info.addEventListener("click", inspect);
  check.onchange = () => {
    if (check.checked) map.set(id, entry);
    else {
      map.delete(id);
      if (state.activeFocusedFeatureId === id) state.activeFocusedFeatureId = null;
    }
    syncSavedEyes();
    redraw();
  };
  item.addEventListener("click", e => {
    if (!e.target.closest("button, input, label, a, .btn-action-icon")) inspect();
  });
}
