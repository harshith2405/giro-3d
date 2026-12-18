import { fileEye, fileInfo, refreshNavigation } from "./fileControls.js";
import ColorLayer from "@giro3d/giro3d/core/layer/ColorLayer.js";
import VectorSource from "@giro3d/giro3d/sources/VectorSource.js";
import GeoJSON from "ol/format/GeoJSON.js";
import { Circle, Fill, Stroke, Style } from "ol/style.js";
import { state } from "../core/state.js";

const FEATURE_API_BASE = "https://projects.polygongeo.com/api/v1";

// Standard 2D Topo color palette matching Final-UI map.component.ts & /api/v1/view
const LAYER_PALETTE = {
  boundary: "#FF0000",
  outer_boundary: "#FF0000",
  road: "#000000",
  roads: "#000000",
  "roads 30 m": "#334155",
  "roads 15.24 m": "#334155",
  "roads 12.19 m": "#334155",
  "roads 10.06 m": "#334155",
  "service road": "#334155",
  "master plan road": "#334155",
  "pucca houses": "#FE1818",
  "pucca house": "#FE1818",
  "pacca houses": "#FE1818",
  "katcha houses": "#FE1818",
  "kutcha house": "#FE1818",
  "tiny houses": "#0000FF",
  "tiny house": "#0000FF",
  buildings: "#FE1818",
  building: "#FE1818",
  infrastructure: "#FE1818",
  wells: "#0000FF",
  well: "#0000FF",
  "mine properties": "#FE1818",
  ponds: "#0000FF",
  pond: "#0000FF",
  schools: "#FE1818",
  school: "#FE1818",
  temples: "#FFFF00",
  temple: "#FFFF00",
  mosques: "#4D584C",
  mosque: "#4D584C",
  nala: "#3D88FB",
  "water bodies": "#3D88FB",
  waterbodies: "#3D88FB",
  stream: "#3D88FB",
  "signal tower": "#BAAFAF",
  transformer: "#FF0000",
  other: "#FE1818",
};

const OUTLINE_ONLY_KEYS = new Set(["boundary", "outer_boundary"]);

const dbFeatureCache = new Map();
let viewColorMapPromise = null;

/**
 * Fetches and caches the global topography color map from `/api/v1/view`.
 * Memoizes a single session promise and degrades to an empty map if the request fails.
 * @returns {Promise<Map<string, string>>}
 */
function getViewColorMap() {
  if (!viewColorMapPromise) {
    viewColorMapPromise = fetch(`${FEATURE_API_BASE}/view`)
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        const map = new Map();
        for (const t of data?.topographies || []) {
          const key = String(t.name || "").trim().toLowerCase();
          const color = String(t.fillColor || t.color || "").trim();
          if (key && /^#[a-f0-9]{3,8}$/i.test(color)) map.set(key, color);
        }
        return map;
      })
      .catch(() => new Map());
  }
  return viewColorMapPromise;
}

/**
 * Fetches and caches survey GeoJSON features keyed by `projectId:surveyId`.
 * Evicts failed promises from the cache so subsequent layer toggles can retry the request.
 * @param {string} projectId
 * @param {string} [surveyId]
 * @returns {Promise<object>}
 */
function getDbGeoJson(projectId, surveyId) {
  const cacheKey = `${projectId}:${surveyId || ""}`;
  if (!dbFeatureCache.has(cacheKey)) {
    const query = surveyId ? `?surveyId=${encodeURIComponent(surveyId)}` : "";
    const promise = fetch(`${FEATURE_API_BASE}/dynamic-vectors/features/${encodeURIComponent(projectId)}${query}`)
      .then(r => {
        if (!r.ok) throw new Error("Could not load survey topography");
        return r.json();
      })
      .catch(err => {
        dbFeatureCache.delete(cacheKey);
        throw err;
      });
    dbFeatureCache.set(cacheKey, promise);
  }
  return dbFeatureCache.get(cacheKey);
}

/**
 * Resolves a hex color for a layer key using the standard palette, then API view colors, then a default red.
 * @param {string} key
 * @param {Map<string, string>} viewColors
 * @returns {string}
 */
function resolveLayerColor(key, viewColors) {
  return LAYER_PALETTE[key] || viewColors.get(key) || "#FE1818";
}

/**
 * Builds an OpenLayers Style for a topography layer based on color, boundary status, and road key.
 * Leaves boundary polygons unfilled and appends `40` alpha only to 6-digit hex colors so non-6-digit colors stay valid.
 * @param {string} color
 * @param {boolean} isBoundary
 * @param {string} key
 * @returns {Style}
 */
function makeStyle(color, isBoundary, key) {
  const isRoad = key === "road" || key.startsWith("roads") || key.includes("road");
  const stroke = new Stroke({ color, width: isBoundary ? 2.5 : isRoad ? 2.5 : 2 });
  const fill = isBoundary ? null : new Fill({ color: color + (/^#[a-f0-9]{6}$/i.test(color) ? "40" : "") });
  const zIndex = isBoundary ? 10 : isRoad ? 8 : 4;
  return new Style({
    stroke,
    fill,
    zIndex,
    image: new Circle({
      radius: 4.5,
      fill: new Fill({ color }),
      stroke: new Stroke({ color: "#ffffff", width: 1 }),
    }),
  });
}

/**
 * Groups raw GeoJSON features by layer name and attaches resolved colors and boundary flags.
 * Merges layer names case-insensitively while preferring capitalized display names, and sorts `boundary` first and `other` last.
 * @param {object} geojson
 * @param {Map<string, string>} viewColors
 * @returns {object[]}
 */
function groupDbFeatures(geojson, viewColors) {
  const groups = new Map();
  for (const feature of geojson?.features || []) {
    const rawName = String(feature?.properties?.layer_name || "").trim();
    const displayName = rawName || "Other";
    const key = displayName.toLowerCase();
    let group = groups.get(key);
    if (!group) {
      group = { key, name: displayName, rawFeatures: [] };
      groups.set(key, group);
    } else if (rawName && /[A-Z]/.test(rawName[0]) && !/[A-Z]/.test(group.name[0])) {
      // Prefer properly capitalized display name when merging case variants (e.g. "Pucca Houses" vs "pucca houses")
      group.name = displayName;
    }
    group.rawFeatures.push(feature);
  }

  return [...groups.values()]
    .sort((a, b) => {
      if (a.key === "other") return 1;
      if (b.key === "other") return -1;
      if (a.key === "boundary") return -1;
      if (b.key === "boundary") return 1;
      return a.name.localeCompare(b.name);
    })
    .map(group => ({
      ...group,
      color: resolveLayerColor(group.key, viewColors),
      isBoundary: OUTLINE_ONLY_KEYS.has(group.key),
    }));
}

// Each survey can supply topography: [{ name: "Roads", url: "...geojson", color: "#526577", count: 24 }]
// and/or dbProjectId + dbSurveyId to fetch grouped 2D features from survey_features.
/**
 * Wires up the Workspace Topography panel for static GeoJSON and DB-backed survey layers.
 * @param {Function} namedLayers Callback returning `{ enabled: boolean }[]` for user-created named layers.
 * @param {Function} toggleNamedLayers Callback invoked with a boolean when the master toggle switches all layers.
 * @returns {Function} State reflection helper (`reflect`) to sync the master checkbox and empty-state note.
 */
export function initTopography(namedLayers, toggleNamedLayers) {
  const master = document.getElementById("wsTopoAll");
  const list = document.getElementById("wsConfiguredLayers");
  const emptyNote = document.getElementById("wsEmptyLayers");
  let entries = [], surveyKey, preferences = new Map(), loadToken = 0;
  let sharedDbLayer = null, sharedDbSource = null;
  const enabledDbKeys = new Set();
  const dbStyles = new Map();
  let dbGeoJsonReady = false;
  let dbLayerCreating = null;

  /**
   * Synchronizes the master topography checkbox (checked/indeterminate) and empty-state message.
   * @param {boolean} [loading]
   */
  function reflect(loading = false) {
    const named = namedLayers();
    const total = entries.length + named.length;
    const count = entries.filter(e => e.enabled).length + named.filter(layer => layer.enabled).length;
    emptyNote.textContent = loading ? "Loading topography layers…" : "No layers for this survey yet.";
    emptyNote.hidden = !loading && total > 0;
    refreshNavigation();
    master.disabled = !total;
    master.checked = count > 0;
    master.indeterminate = count > 0 && count < total;
  }

  /**
   * Appends a layer toggle row with color swatch, feature count label, and switch control to the panel list.
   * @param {string} labelText
   * @param {string} color
   * @param {number|string} initialCount
   * @param {Function} onToggle
   * @returns {{ status: HTMLElement, check: HTMLInputElement }}
   */
  function createRow(labelText, color, initialCount, onToggle) {
    const row = document.createElement("div");
    row.className = "ws-layer";
    const swatch = document.createElement("i");
    swatch.style.backgroundColor = color;
    const status = document.createElement("small");
    const name = document.createElement("span");
    name.className = "ws-layer-name";
    name.textContent = labelText;
    status.textContent = initialCount ? "(" + initialCount + ")" : "";
    const check = document.createElement("input");
    check.type = "checkbox";
    const key = "topography:" + labelText;
    const inspect = () => {
      if (!check.checked) check.click();
      document.dispatchEvent(new CustomEvent("topography-info", { detail: { key, name: labelText, count: initialCount } }));
    };
    name.append(" ", status);
    row.append(swatch, name, fileEye(key, labelText, check, inspect), fileInfo(labelText, inspect));
    row.onclick = e => {
      if (!e.target.closest("button, label")) check.click();
    };
    list.append(row);
    check.onchange = () => onToggle(check.checked);
    return { status, check };
  }

  /**
   * Lazily creates and attaches a single shared Giro3D ColorLayer containing all DB topography groups.
   * Consolidates groups into one ColorLayer (with single-flight and stale-token guards) to stay within WebGL ColorLayer limits.
   * @param {object} map
   * @param {number} token
   * @returns {Promise<ColorLayer|null>}
   */
  async function ensureSharedDbLayer(map, token) {
    if (sharedDbLayer) return sharedDbLayer;
    if (dbLayerCreating) return dbLayerCreating;
    dbLayerCreating = (async () => {
      const parser = new GeoJSON();
      const allFeatures = [];
      for (const entry of entries) {
        if (!entry.dbGroup) continue;
        const parsed = parser.readFeatures(
          { type: "FeatureCollection", features: entry.dbGroup.rawFeatures },
          { dataProjection: "EPSG:4326", featureProjection: "EPSG:3395" }
        );
        for (const f of parsed) {
          f.set("_wsLayerKey", entry.dbGroup.key);
          allFeatures.push(f);
        }
      }
      if (token !== loadToken || map !== state.map) return null;
      const source = new VectorSource({
        data: allFeatures,
        style: feature => {
          const key = feature.get("_wsLayerKey");
          return enabledDbKeys.has(key) ? dbStyles.get(key) : null;
        },
      });
      const layer = new ColorLayer({ name: "Topography Layers", extent: map.extent, source });
      await map.addLayer(layer);
      if (token !== loadToken || map !== state.map) return null;
      sharedDbSource = source;
      sharedDbLayer = layer;
      dbGeoJsonReady = true;
      return layer;
    })();
    try {
      return await dbLayerCreating;
    } finally {
      dbLayerCreating = null;
    }
  }

  /**
   * Enables or disables a DB-backed topography group, initializing the shared ColorLayer on first activation.
   * @param {object} entry
   * @param {boolean} enabled
   * @param {number} token
   */
  async function toggleDbEntry(entry, enabled, token) {
    entry.enabled = enabled;
    preferences.set(entry.config.name, enabled);
    entry.check.checked = enabled;
    if (enabled) enabledDbKeys.add(entry.dbGroup.key);
    else enabledDbKeys.delete(entry.dbGroup.key);
    reflect();

    if (enabled && !dbGeoJsonReady) {
      entry.status.textContent = "Loading…";
      try {
        await ensureSharedDbLayer(entry.map, token);
        if (token !== loadToken || entry.map !== state.map) return;
        entry.status.textContent = "(" + entry.dbGroup.rawFeatures.length + ")";
      } catch {
        if (token !== loadToken || entry.map !== state.map) return;
        entry.enabled = false;
        entry.check.checked = false;
        enabledDbKeys.delete(entry.dbGroup.key);
        preferences.delete(entry.config.name);
        entry.status.textContent = "Couldn’t load";
        reflect();
        return;
      }
    }

    if (sharedDbLayer && sharedDbSource && entry.map === state.map) {
      sharedDbLayer.visible = enabledDbKeys.size > 0;
      sharedDbSource.update();
      state.instance?.notifyChange(entry.map);
    }
  }

  /**
   * Enables or disables a static GeoJSON topography layer, fetching and attaching its ColorLayer lazily.
   * Aborts cleanly if the active map changes while fetching.
   * @param {object} entry
   * @param {boolean} enabled
   */
  async function toggleStaticEntry(entry, enabled) {
    entry.enabled = enabled;
    preferences.set(entry.config.name, enabled);
    entry.check.checked = enabled;
    reflect();
    if (!entry.layer && enabled && !entry.loading) {
      entry.loading = true;
      entry.status.textContent = "Loading…";
      try {
        const config = entry.config, color = config.color || "#6743b6";
        const response = await fetch(config.url);
        if (!response.ok) throw new Error("Layer unavailable");
        const features = new GeoJSON().readFeatures(await response.json(), {
          dataProjection: config.projection || "EPSG:4326", featureProjection: "EPSG:3395"
        });
        if (entry.map !== state.map) return;
        const layer = new ColorLayer({
          name: config.name,
          source: new VectorSource({ data: features, style: makeStyle(color, false, config.name.toLowerCase()) }),
        });
        await entry.map.addLayer(layer);
        if (entry.map !== state.map) return;
        entry.layer = layer;
        entry.status.textContent = "(" + features.length + ")";
      } catch {
        if (state.map !== entry.map) return;
        entry.enabled = false;
        entry.check.checked = false;
        preferences.delete(entry.config.name);
        entry.status.textContent = "Couldn’t load";
        reflect();
      } finally { entry.loading = false; }
    }
    if (entry.layer) {
      entry.layer.visible = entry.enabled;
      state.instance?.notifyChange(entry.map);
    }
  }

  /**
   * Dispatches a layer visibility toggle to either the shared DB handler or the static GeoJSON handler.
   * @param {object} entry
   * @param {boolean} enabled
   */
  function toggle(entry, enabled) {
    if (entry.dbGroup) return toggleDbEntry(entry, enabled, entry.token);
    return toggleStaticEntry(entry, enabled);
  }

  master.onchange = () => {
    const enabled = master.checked;
    for (const entry of entries) toggle(entry, enabled);
    toggleNamedLayers(enabled);
  };
  document.addEventListener("workspace-map", async ({ detail: { map, project } }) => {
    const token = ++loadToken;
    const key = JSON.stringify([project.folderName, project.workspaceSurveyId || project.surveyId]);
    if (surveyKey !== key) preferences = new Map();
    surveyKey = key;
    list.replaceChildren();
    sharedDbLayer = null;
    sharedDbSource = null;
    dbGeoJsonReady = false;
    dbLayerCreating = null;
    enabledDbKeys.clear();
    dbStyles.clear();

    entries = (project.topography || []).filter(c => c.name && c.url).map(config => {
      const entry = { config, map, enabled: false };
      const ui = createRow(config.name, config.color || "#6743b6", config.count ?? "", checked => toggle(entry, checked));
      entry.status = ui.status;
      entry.check = ui.check;
      return entry;
    });
    entries.forEach(e => {
      if (preferences.get(e.config.name) ?? e.config.visible) toggle(e, true);
    });

    if (!project.dbProjectId) {
      reflect(false);
      return;
    }

    reflect(true);
    try {
      const [geojson, viewColors] = await Promise.all([
        getDbGeoJson(project.dbProjectId, project.dbSurveyId),
        getViewColorMap(),
      ]);
      if (token !== loadToken || map !== state.map) return;
      const groups = groupDbFeatures(geojson, viewColors);
      for (const group of groups) {
        dbStyles.set(group.key, makeStyle(group.color, group.isBoundary, group.key));
        const config = { name: group.name, color: group.color, visible: false };
        const entry = { config, map, dbGroup: group, token, enabled: false };
        const ui = createRow(group.name, group.color, group.rawFeatures.length, checked => toggle(entry, checked));
        entry.status = ui.status;
        entry.check = ui.check;
        entries.push(entry);
      }
      entries.forEach(e => {
        if (e.dbGroup && (preferences.get(e.config.name) ?? e.config.visible)) toggle(e, true);
      });
      reflect(false);
    } catch {
      if (token !== loadToken || map !== state.map) return;
      reflect(false);
    }
  });
  reflect(false);
  return reflect;
}
