// src/core/state.js
// Centralized shared application state across all viewer modules

export const state = {
  // 3D Engine & Layers
  instance: null,
  map: null,
  elevationLayer: null,
  orthoLayer: null,
  activeProject: null,
  elevationRange: { min: 0, max: 1000 },
  terrainExaggeration: 1.0,
  slopeColorMap: null,
  controls: null,

  // Scoped Dynamic Folder Stores (Strictly in-memory, scoped per survey)
  knownProfileFolders: new Set(),
  knownVolumeFolders: new Set(),
  sessionCreatedProfileFolders: new Set(),
  sessionCreatedVolumeFolders: new Set(),

  // IBM Multi-Temporal Audit Context
  isIBM: false,
  isIbmProfileComparison: false,
  ibmComparisonPastSurveyKey: null,
  currentProfileComparisonData: null,
  cachedDiffHeatmapData: null,
  diffLayer: null,
  diffSource: null,
  diffCanvas: null,
  ibmDetectedZones: [],
  ibmAllDetectedZones: null,
  selectedIbmZone: null,
  ibmCurrentVolumeOutlineId: null,
  ibmZoneFilter: "all", // "all" | "cut" | "fill"
  ibmZonePreset: "1000m", // "top5" | "top10" | "1000m" | "2500m" | "all" | "custom"
  ibmZoneThreshold: 1.5,
  ibmZoneSortBy: "volume", // "volume" | "area" | "relief"
  ibmZoneIsolateSelected: false,
  ibmZoneBadgeMode: "compact_vol", // "compact" | "compact_vol"
  ibmMinAreaFilter: 1000,
  ibmMinVolumeFilter: 500,
  isIbmZonesVisible: true,

  // Overlays & Workspaces
  isTerrainClippedToRoi: false,
  isGridOverlayActive: false,
  isHeatmapOverlayActive: false,
  isContourOverlayActive: false,

  // Multi-Select Visualization
  activeFocusedFeatureId: null,
  isMultiSelectReports: false,
  isMultiSelectVolumes: false,
  multiSelectedReportsMap: new Map(),
  multiSelectedVolumesMap: new Map(),

  // Active Tool & Save Context
  activeInfoTool: null,
  activeToolSaveData: null,
  volumeSaveMode: "SINGLE", // "SINGLE" | "BATCH"
  isProfilesEditMode: false,
  isVolumesEditMode: false,
  isRoisEditMode: false,

  // Simple / Path Profile / Volume Measurements
  measureState: "IDLE", // IDLE | SELECTING | FINISHED | FINISHED_VOLUME | FINISHED_POINT | FINISHED_ROI_POLY | SELECTING_POINT
  workspaceDrawingKind: null,
  planningSketch: false,
  measureMode: "NONE", // NONE | SIMPLE | PROFILE | REDRAW | VOLUME | POINT | ROI_POLY
  measureStartPoint: null,
  measureEndPoint: null,
  measureStartCoord: null,
  measureEndCoord: null,
  currentProfilePoints3D: [],
  currentProfileData: [],
  currentProfileHover3DPoint: null,
  currentProfilePinnedIndex: null,
  currentProfilePinned3DPoint: null,

  // Point Drawing
  pointDrawPoint: null,
  pointDrawCoord: null,

  // Volume
  volumePoints: [],
  volumeMousePoint: null,
  uploadedVolumeFileName: "",

  // Multi-Polygon KML State
  multiKmlPolygons: [],
  activeKmlPolyIndex: 0,
  expandedKmlPolyIndex: -1,
  isMultiSaveMode: false,

  // ROI State
  roiState: "IDLE", // IDLE | SELECTING
  roiDragging: false,
  roiStart: null,
  roiEnd: null,
  roiDragStartScreen: null,
  roiPolyPoints: [],
  roiPolyMousePoint: null,
  kmlWorldPoints: [],

  // Charts
  miniChart: null,
  fullChart: null,

  // Current Viewing Feature for Inline Rename & Inspection
  currentViewingFeature: null,
};

/**
 * Update the on-screen status bar text if a `.status` element is present.
 * @param {string} text - Status message to display.
 */
export function updateStatus(text) {
  const el = document.querySelector(".status");
  if (el) el.textContent = text;
}

/**
 * Update or hide the top-center live map guidance HUD banner.
 * @param {string} icon - Emoji or icon text shown beside the guidance message.
 * @param {string} text - Guidance prompt; passing an empty string hides the HUD.
 */
export function setLiveGuidance(icon, text) {
  const liveGuidanceHud = document.getElementById("liveGuidanceHud");
  const guidanceIcon = document.getElementById("guidanceIcon");
  const guidanceText = document.getElementById("guidanceText");
  if (!liveGuidanceHud) return;
  if (!text) {
    liveGuidanceHud.classList.add("hidden");
    return;
  }
  if (guidanceIcon) guidanceIcon.textContent = icon;
  if (guidanceText) guidanceText.textContent = text;
  liveGuidanceHud.classList.remove("hidden");
}
