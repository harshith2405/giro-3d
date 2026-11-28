// src/tools/heatmap.js
// IBM Multi-Temporal Elevation Difference Heatmap (ΔZ), COG Streaming & Solid Shaders

import { fromUrl } from "geotiff";
import Extent from "@giro3d/giro3d/core/geographic/Extent.js";
import StaticImageSource from "@giro3d/giro3d/sources/StaticImageSource.js";
import ColorLayer from "@giro3d/giro3d/core/layer/ColorLayer.js";
import { giroCrs } from "../config/crs.js";
import { state, setLiveGuidance } from "../core/state.js";
import { chattibhariatuConfig } from "../config/projects.js";
import { showCustomAlert } from "../ui/dialogs.js";
import { resetRoiState } from "./roiState.js";
import { clearAllLeftPanelState } from "../services/clearState.js";
import { clearMeasure } from "./measure.js";
import { updateElevationProfile } from "./profile.js";
import { generateMiningVolumePDFReport } from "../services/miningReport.js";
import {
  detectCutFillZones,
  updateIbmZonesSvg,
  selectIbmZone,
  applyIbmZoneFilters,
  flyToIbmZone,
  exportZoneToKml,
  exportAllZonesToKml,
  exportAllZonesToPdf
} from "./zoneDetection.js";

/** Populate past survey dropdown lists for IBM multi-temporal comparisons */
export function populateIbmSurveys() {
  const profileSelect = document.getElementById("ibmProfilePastSurveySelect");
  const heatmapSelect = document.getElementById("ibmHeatmapPastSurveySelect");
  const zonesSelect = document.getElementById("ibmZonesPastSurveySelect");
  if (!profileSelect || !heatmapSelect) return;

  const urlParams = new URLSearchParams(window.location.search);
  const activeSurveyId = (state.activeProject?.surveyId || urlParams.get("survey") || "october_2026").toLowerCase();
  const activeBaseKey = activeSurveyId.replace(/_2026$/, "");

  const allSurveys = chattibhariatuConfig.surveys || {};

  profileSelect.innerHTML = '<option value="">Select past survey to compare...</option>';
  heatmapSelect.innerHTML = '<option value="">Select past survey...</option>';
  if (zonesSelect) zonesSelect.innerHTML = '<option value="">Select past survey to compare...</option>';

  const surveyOrder = ["october_2026", "september_2026", "august_2026", "july_2026", "june_2026", "may_2026"];
  let firstPastKey = null;

  surveyOrder.forEach(key => {
    const sInfo = allSurveys[key];
    if (!sInfo) return;
    const keyBase = key.toLowerCase().replace(/_2026$/, "");

    // NEVER list the active survey in past comparison dropdowns
    if (key.toLowerCase() === activeSurveyId || keyBase === activeBaseKey) return;

    if (!firstPastKey) firstPastKey = key;

    const label = sInfo.displayName || key.replace(/_/g, " ").replace(/\b\w/g, l => l.toUpperCase());

    const opt1 = document.createElement("option");
    opt1.value = key;
    opt1.textContent = label;
    profileSelect.appendChild(opt1);

    const opt2 = document.createElement("option");
    opt2.value = key;
    opt2.textContent = label;
    heatmapSelect.appendChild(opt2);

    if (zonesSelect) {
      const opt3 = document.createElement("option");
      opt3.value = key;
      opt3.textContent = label;
      zonesSelect.appendChild(opt3);
    }
  });

  if (firstPastKey) {
    if (!profileSelect.value) profileSelect.value = firstPastKey;
    if (!heatmapSelect.value) heatmapSelect.value = firstPastKey;
    if (zonesSelect && !zonesSelect.value) zonesSelect.value = firstPastKey;
  }

  // Cross-tool synchronization across all IBM survey dropdowns
  document.querySelectorAll(".ibm-survey-synced-select").forEach(sel => {
    sel.addEventListener("change", (e) => {
      const val = e.target.value;
      document.querySelectorAll(".ibm-survey-synced-select").forEach(other => {
        if (other !== e.target && other.value !== val) {
          other.value = val;
        }
      });
    });
  });
}

/** Clear active IBM path profile comparison state */
export function clearIbmProfileComparison() {
  state.isIbmProfileComparison = false;
  state.ibmComparisonPastSurveyKey = null;
  state.currentProfileComparisonData = null;

  const ibmProfilePastSurveySelect = document.getElementById("ibmProfilePastSurveySelect");
  const btnIbmStartProfileText = document.getElementById("btnIbmStartProfileText");
  const btnIbmClearProfile = document.getElementById("btnIbmClearProfile");
  const compMetrics = document.getElementById("profileComparisonMetrics");

  if (ibmProfilePastSurveySelect) ibmProfilePastSurveySelect.value = "";
  if (btnIbmStartProfileText) btnIbmStartProfileText.textContent = "Click 2 Points on Map";
  if (btnIbmClearProfile) btnIbmClearProfile.classList.add("hidden");
  if (compMetrics) compMetrics.classList.add("hidden");

  if (state.currentProfileData && state.currentProfileData.length > 0) {
    updateElevationProfile();
  } else {
    clearMeasure();
  }
  setLiveGuidance(null, null);
}

/** Render ΔZ heatmap pixel data onto high-speed HTML5 Canvas with 100% solid opacity */
export function renderDifferenceHeatmapCanvas(filterType = "all", customMin = null, customMax = null) {
  if (!state.cachedDiffHeatmapData || !state.diffCanvas) return;

  const { width, height, diffs, validMask } = state.cachedDiffHeatmapData;
  const ctx = state.diffCanvas.getContext("2d");
  const imgData = ctx.createImageData(width, height);
  const data = imgData.data;

  let totalVisible = 0;
  let totalCut = 0;
  let totalFill = 0;

  const minDiff = (customMin !== null && !isNaN(customMin)) ? customMin : 1.0;
  const maxDiff = (customMax !== null && !isNaN(customMax)) ? customMax : 100.0;

  for (let i = 0; i < diffs.length; i++) {
    const pIdx = i * 4;
    if (validMask[i] === 0) {
      data[pIdx + 3] = 0;
      continue;
    }

    const dZ = diffs[i];
    const absDZ = Math.abs(dZ);

    let isMatch = false;
    if (filterType === "all") isMatch = absDZ >= minDiff && absDZ <= maxDiff;
    else if (filterType === "1-2m") isMatch = absDZ >= 1.0 && absDZ < 2.0;
    else if (filterType === "2-5m") isMatch = absDZ >= 2.0 && absDZ < 5.0;
    else if (filterType === "5m+") isMatch = absDZ >= 5.0 && absDZ <= maxDiff;
    else if (filterType === "cut") isMatch = dZ <= -minDiff && dZ >= -maxDiff;
    else if (filterType === "fill") isMatch = dZ >= minDiff && dZ <= maxDiff;
    else if (filterType === "custom") isMatch = absDZ >= minDiff && absDZ <= maxDiff;

    if (!isMatch) {
      data[pIdx + 3] = 0; // 100% Transparent
      continue;
    }

    totalVisible++;

    if (dZ < 0) {
      totalCut++;
      // Continuous Cut Ramp: Amber (1m) -> Orange (2.5m) -> Crimson (5m) -> Burgundy (15m+)
      let r, g, b;
      if (absDZ <= 2.0) {
        const t = Math.max(0, Math.min(1, (absDZ - 1.0) / 1.0));
        r = Math.round(234 + t * (249 - 234));
        g = Math.round(179 + t * (115 - 179));
        b = Math.round(8 + t * (22 - 8));
      } else if (absDZ <= 5.0) {
        const t = (absDZ - 2.0) / 3.0;
        r = Math.round(249 + t * (239 - 249));
        g = Math.round(115 + t * (68 - 115));
        b = Math.round(22 + t * (68 - 22));
      } else {
        const t = Math.min(1.0, (absDZ - 5.0) / 10.0);
        r = Math.round(239 + t * (159 - 239));
        g = Math.round(68 + t * (18 - 68));
        b = Math.round(68 + t * (57 - 68));
      }
      data[pIdx] = r;
      data[pIdx + 1] = g;
      data[pIdx + 2] = b;
      data[pIdx + 3] = 255; // 100% solid opacity
    } else {
      totalFill++;
      // Continuous Fill Ramp: Mint (1m) -> Emerald -> Cyan (3m) -> Blue -> Purple (10m+)
      let r, g, b;
      if (absDZ <= 2.0) {
        const t = Math.max(0, Math.min(1, (absDZ - 1.0) / 1.0));
        r = Math.round(34 + t * (16 - 34));
        g = Math.round(197 + t * (185 - 197));
        b = Math.round(94 + t * (129 - 94));
      } else if (absDZ <= 5.0) {
        const t = (absDZ - 2.0) / 3.0;
        r = Math.round(16 + t * (59 - 16));
        g = Math.round(185 + t * (130 - 185));
        b = Math.round(129 + t * (246 - 129));
      } else {
        const t = Math.min(1.0, (absDZ - 5.0) / 10.0);
        r = Math.round(59 + t * (168 - 59));
        g = Math.round(130 + t * (85 - 130));
        b = Math.round(246 + t * (247 - 246));
      }
      data[pIdx] = r;
      data[pIdx + 1] = g;
      data[pIdx + 2] = b;
      data[pIdx + 3] = 255; // 100% solid opacity
    }
  }

  ctx.putImageData(imgData, 0, 0);

  const ibmHeatmapDiffSummaryBadge = document.getElementById("ibmHeatmapDiffSummaryBadge");
  if (ibmHeatmapDiffSummaryBadge) {
    if (filterType === "all") ibmHeatmapDiffSummaryBadge.textContent = `${totalVisible.toLocaleString()} px`;
    else if (filterType === "cut") ibmHeatmapDiffSummaryBadge.textContent = `Cut: ${totalCut.toLocaleString()} px`;
    else if (filterType === "fill") ibmHeatmapDiffSummaryBadge.textContent = `Fill: ${totalFill.toLocaleString()} px`;
    else if (filterType === "custom") ibmHeatmapDiffSummaryBadge.textContent = `${minDiff}m - ${maxDiff}m (${totalVisible.toLocaleString()} px)`;
    else ibmHeatmapDiffSummaryBadge.textContent = `${filterType.toUpperCase()}`;
  }
}

/** Refresh the Giro3D ColorLayer with flipY: false and proper opacity */
export async function refreshDiffLayerOnMap() {
  const map = state.map;
  if (!state.cachedDiffHeatmapData || !state.diffCanvas || !map) return;
  const extent = state.cachedDiffHeatmapData.extent;

  if (state.diffLayer) {
    try { map.removeLayer(state.diffLayer); } catch (e) {}
    state.diffLayer = null;
  }

  state.diffSource = new StaticImageSource({
    source: state.diffCanvas,
    extent: extent,
    flipY: false, // Strictly preserve flipY: false requirement
  });

  const opacitySlider = document.getElementById("ibmHeatmapOpacitySlider");
  const currentOpacity = opacitySlider ? (parseFloat(opacitySlider.value) / 100) : 1.0;

  state.diffLayer = new ColorLayer({
    name: "ElevationDifferenceHeatmap",
    extent: extent,
    source: state.diffSource,
    opacity: currentOpacity,
  });

  await map.addLayer(state.diffLayer);
  state.instance.notifyChange(state.diffLayer);

  const floatingHud = document.getElementById("heatmapFloatingHud");
  if (floatingHud) floatingHud.classList.remove("hidden");
}

/**
 * Computes mining cut/fill volumes based on:
 * 1. Multi-temporal Digital Elevation Model of Difference (DoD) between Present & Previous Surveys
 * 2. Minimum Level of Detection (T) threshold filtering to eliminate sub-meter drone survey noise
 * 3. Exact volumetric accounting: Cut = Excavation (ΔZ < -T), Fill = Dumping (ΔZ > T), Net = Cut - Fill
 * @param {number} threshold - Minimum Level of Detection (T) in meters.
 * @returns {Object|null} Volumetric metrics object.
 */
export function computeVolumetricMetrics(threshold = 0.5) {
  if (!state.cachedDiffHeatmapData) return null;
  const { width: W, height: H, bbox, diffs, validMask, currentElevs, pastElevs, pastSurveyKey } = state.cachedDiffHeatmapData;

  const minX = bbox[0];
  const minY = bbox[1];
  const maxX = bbox[2];
  const maxY = bbox[3];

  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const cellW = spanX / W;
  const cellH = spanY / H;
  const pixelArea = cellW * cellH;

  const totalPixels = W * H;

  // Step 1: Calculate survey elevation profiles (mean, min, max)
  let sumZ1 = 0;
  let sumZ2 = 0;
  let minZ1 = Infinity;
  let maxZ1 = -Infinity;
  let minZ2 = Infinity;
  let maxZ2 = -Infinity;
  let validCount = 0;

  for (let i = 0; i < totalPixels; i++) {
    if (validMask[i] !== 1) continue;
    const z1 = currentElevs ? currentElevs[i] : 0;
    const z2 = pastElevs ? pastElevs[i] : 0;
    sumZ1 += z1;
    sumZ2 += z2;
    if (z1 < minZ1) minZ1 = z1;
    if (z1 > maxZ1) maxZ1 = z1;
    if (z2 < minZ2) minZ2 = z2;
    if (z2 > maxZ2) maxZ2 = z2;
    validCount++;
  }

  if (validCount === 0) return null;

  const currAvgElev = sumZ1 / validCount;
  const pastAvgElev = sumZ2 / validCount;

  // Step 2: Calculate Cut & Fill volumes from the difference heatmap
  // In Colliery Leveling Logic:
  // CUT = Stockpiles, Waste Dumps & Mounds above surface (dZ > T) -> Volume to be cut to level even
  // FILL = Pit Voids, Benches & Trenches below surface (dZ < -T) -> Volume to be filled to level even
  // NET = CUT - FILL
  const safeThreshold = Math.max(0.1, (threshold !== null && !isNaN(threshold) && threshold > 0) ? threshold : 0.5);

  let totalCutVol = 0;
  let totalFillVol = 0;
  let cutPixelCount = 0;
  let fillPixelCount = 0;
  let maxCutHeight = 0;
  let maxFillDepth = 0;
  let sumDeltaZ = 0;

  for (let i = 0; i < totalPixels; i++) {
    if (validMask[i] !== 1) continue;

    const dZ = diffs[i]; // z1 - z2 (Current October - Past September)
    sumDeltaZ += dZ;

    if (dZ > safeThreshold) {
      // Ground rose above past surface -> Stockpiles / Overburden Dumps -> CUT to level even
      const h = dZ;
      totalCutVol += h * pixelArea;
      cutPixelCount++;
      if (h > maxCutHeight) maxCutHeight = h;
    } else if (dZ < -safeThreshold) {
      // Ground dropped below past surface -> Pit Benches / Voids -> FILL to level even
      const d = -dZ;
      totalFillVol += d * pixelArea;
      fillPixelCount++;
      if (d > maxFillDepth) maxFillDepth = d;
    }
  }

  const cutArea = cutPixelCount * pixelArea;
  const fillArea = fillPixelCount * pixelArea;
  const unchangedPixelCount = validCount - cutPixelCount - fillPixelCount;
  const unchangedArea = unchangedPixelCount * pixelArea;
  const totalSurveyArea = validCount * pixelArea;

  // Net Volume: NET = CUT - FILL
  const netVolume = totalCutVol - totalFillVol;
  const isNetDumped = netVolume >= 0;
  const absNetVolume = Math.abs(netVolume);

  const pastSurvey = chattibhariatuConfig.surveys?.[pastSurveyKey];
  const metrics = {
    threshold: safeThreshold,
    pixelArea,
    cellWidth: cellW,
    cellHeight: cellH,
    validCount,
    totalSurveyArea,
    currAvgElev,
    pastAvgElev,
    currMinElev: isFinite(minZ1) ? minZ1 : 0,
    currMaxElev: isFinite(maxZ1) ? maxZ1 : 0,
    pastMinElev: isFinite(minZ2) ? minZ2 : 0,
    pastMaxElev: isFinite(maxZ2) ? maxZ2 : 0,
    totalCutVol,
    totalFillVol,
    cutArea,
    fillArea,
    cutPixelCount,
    fillPixelCount,
    unchangedArea,
    unchangedPixelCount,
    maxCutHeight,
    maxFillDepth,
    netVolume,
    isNetDumped,
    absNetVolume,
    meanDiff: sumDeltaZ / validCount,
    currentSurveyName: state.activeProject?.displayName || "October 2026",
    pastSurveyName: pastSurvey?.displayName || pastSurveyKey
  };

  state.cachedDiffHeatmapData.volumetricMetrics = metrics;
  return metrics;
}

/**
 * Updates the Mining Volumetric Audit card UI with freshly calculated metrics.
 * @param {Object} metrics - Computed volumetric metrics.
 */
export function renderVolumetricAuditCard(metrics) {
  const card = document.getElementById("ibmVolumetricAuditCard");
  if (!card) return;
  if (!metrics) {
    card.classList.add("hidden");
    return;
  }

  card.classList.remove("hidden");

  // Survey Overview Labels
  const currLabel = document.getElementById("ibmVolCurrSurveyLabel");
  const currAvg = document.getElementById("ibmVolCurrAvgElev");
  const pastLabel = document.getElementById("ibmVolPastSurveyLabel");
  const pastAvg = document.getElementById("ibmVolPastAvgElev");

  if (currLabel) currLabel.textContent = `Present: ${metrics.currentSurveyName}`;
  if (currAvg) currAvg.textContent = `Avg: ${metrics.currAvgElev.toFixed(2)} m`;
  if (pastLabel) pastLabel.textContent = `Previous: ${metrics.pastSurveyName}`;
  if (pastAvg) pastAvg.textContent = `Avg: ${metrics.pastAvgElev.toFixed(2)} m`;

  // Total Cut & Total Fill DoD Metrics
  const totalCutEl = document.getElementById("ibmVolCurrCut");
  const totalFillEl = document.getElementById("ibmVolCurrFill");
  const netVolEl = document.getElementById("ibmVolCurrNet");

  if (totalCutEl) totalCutEl.textContent = `${Number(metrics.totalCutVol).toLocaleString("en-US", { maximumFractionDigits: 0 })} m³`;
  if (totalFillEl) totalFillEl.textContent = `${Number(metrics.totalFillVol).toLocaleString("en-US", { maximumFractionDigits: 0 })} m³`;
  if (netVolEl) {
    const netSign = metrics.netVolume >= 0 ? "+" : "";
    netVolEl.textContent = `${netSign}${Number(metrics.netVolume).toLocaleString("en-US", { maximumFractionDigits: 0 })} m³`;
    netVolEl.style.color = metrics.netVolume >= 0 ? "#10b981" : "#ef4444";
  }

  // Net Survey-to-Survey Evolution Callout Box
  const deltaNetVal = document.getElementById("ibmVolDeltaNetVal");
  const evolutionConclusion = document.getElementById("ibmVolEvolutionConclusion");
  const evolutionBox = document.getElementById("ibmVolEvolutionBox");

  const formattedAbsNet = Number(metrics.absNetVolume).toLocaleString("en-US", { maximumFractionDigits: 0 });

  if (deltaNetVal) {
    const signPrefix = metrics.netVolume >= 0 ? "+" : "-";
    deltaNetVal.textContent = `${signPrefix}${formattedAbsNet} m³`;
    deltaNetVal.style.color = metrics.netVolume >= 0 ? "#059669" : "#dc2626";
  }

  if (evolutionConclusion) {
    if (metrics.netVolume >= 0) {
      evolutionConclusion.textContent = `⛰️ Material Dumped (+${formattedAbsNet} m³ — Volume Increased)`;
      evolutionConclusion.style.background = "rgba(16, 185, 129, 0.15)";
      evolutionConclusion.style.color = "#059669";
    } else {
      evolutionConclusion.textContent = `⛏️ Material Excavated (-${formattedAbsNet} m³ — Volume Decreased)`;
      evolutionConclusion.style.background = "rgba(239, 68, 68, 0.15)";
      evolutionConclusion.style.color = "#dc2626";
    }
  }

  if (evolutionBox) {
    evolutionBox.style.borderColor = metrics.netVolume >= 0 ? "rgba(16, 185, 129, 0.35)" : "rgba(239, 68, 68, 0.35)";
    evolutionBox.style.background = metrics.netVolume >= 0 ? "rgba(16, 185, 129, 0.05)" : "rgba(239, 68, 68, 0.05)";
  }
}

/**
 * Shared helper: Streams COG rasters and computes ΔZ difference grid if not cached.
 */
export async function ensureDiffHeatmapData(pastSurveyKey, onProgress = null) {
  if (state.cachedDiffHeatmapData && state.cachedDiffHeatmapData.pastSurveyKey === pastSurveyKey) {
    return state.cachedDiffHeatmapData;
  }

  const currentElevationUrl = state.activeProject?.elevationUrl;
  const pastSurveyInfo = chattibhariatuConfig.surveys?.[pastSurveyKey];
  if (!pastSurveyInfo || !pastSurveyInfo.elevationUrl) {
    throw new Error("Selected past survey does not have valid elevation data.");
  }
  const pastElevationUrl = pastSurveyInfo.elevationUrl;

  const fullCurrentUrl = currentElevationUrl.startsWith("http")
    ? currentElevationUrl
    : `https://polygon-giro3d.s3.ap-south-2.amazonaws.com/${currentElevationUrl.replace(/^\.\//, "")}`;
  const fullPastUrl = pastElevationUrl.startsWith("http")
    ? pastElevationUrl
    : `https://polygon-giro3d.s3.ap-south-2.amazonaws.com/${pastElevationUrl.replace(/^\.\//, "")}`;

  if (onProgress) onProgress("Reading COG overview levels from S3...");

  const [currentTiff, pastTiff] = await Promise.all([
    fromUrl(fullCurrentUrl),
    fromUrl(fullPastUrl)
  ]);

  const [current0, past0] = await Promise.all([
    currentTiff.getImage(0),
    pastTiff.getImage(0)
  ]);

  const currentBbox = current0.getBoundingBox();
  const pastBbox = past0.getBoundingBox();

  const currentCount = await currentTiff.getImageCount();
  const pastCount = await pastTiff.getImageCount();

  const currentLevel = Math.min(5, currentCount - 1);
  const pastLevel = Math.min(5, pastCount - 1);

  if (onProgress) onProgress(`Streaming DTM rasters (L${currentLevel} & L${pastLevel})...`);

  let currentImg, pastImg, currentRaster, pastRaster;

  try {
    [currentImg, pastImg] = await Promise.all([
      currentTiff.getImage(currentLevel),
      pastTiff.getImage(pastLevel)
    ]);

    const [r1, r2] = await Promise.all([
      currentImg.readRasters(),
      pastImg.readRasters()
    ]);
    currentRaster = r1[0];
    pastRaster = r2[0];
  } catch (fetchErr) {
    console.warn("Retrying with lightweight overview Level 6...", fetchErr);
    if (onProgress) onProgress("Retrying with lightweight overview...");
    const fallbackLevel1 = Math.min(6, currentCount - 1);
    const fallbackLevel2 = Math.min(6, pastCount - 1);
    [currentImg, pastImg] = await Promise.all([
      currentTiff.getImage(fallbackLevel1),
      pastTiff.getImage(fallbackLevel2)
    ]);
    const [r1, r2] = await Promise.all([
      currentImg.readRasters(),
      pastImg.readRasters()
    ]);
    currentRaster = r1[0];
    pastRaster = r2[0];
  }

  const W1 = currentImg.getWidth();
  const H1 = currentImg.getHeight();
  const W2 = pastImg.getWidth();
  const H2 = pastImg.getHeight();

  if (onProgress) onProgress("Computing sub-meter ΔZ difference grid...");

  const totalPixels = W1 * H1;
  const diffs = new Float32Array(totalPixels);
  const validMask = new Uint8Array(totalPixels);
  const currentElevs = new Float32Array(totalPixels);
  const pastElevs = new Float32Array(totalPixels);

  const minX1 = currentBbox[0];
  const minY1 = currentBbox[1];
  const maxX1 = currentBbox[2];
  const maxY1 = currentBbox[3];
  const spanX1 = maxX1 - minX1;
  const spanY1 = maxY1 - minY1;

  const minX2 = pastBbox[0];
  const minY2 = pastBbox[1];
  const maxX2 = pastBbox[2];
  const maxY2 = pastBbox[3];
  const spanX2 = maxX2 - minX2;
  const spanY2 = maxY2 - minY2;

  for (let r = 0; r < H1; r++) {
    const rowOffset = r * W1;
    const Y = maxY1 - (r + 0.5) * (spanY1 / H1);

    if (Y < minY2 || Y > maxY2) continue;

    const normY = (maxY2 - Y) / spanY2 * (H2 - 1);
    if (normY < 0 || normY > H2 - 1) continue;
    const r0 = Math.floor(normY);
    const r1 = Math.min(H2 - 1, r0 + 1);
    const fy = normY - r0;
    const pastRowOffset0 = r0 * W2;
    const pastRowOffset1 = r1 * W2;

    for (let c = 0; c < W1; c++) {
      const idx = rowOffset + c;
      const z1 = currentRaster[idx];
      if (z1 == null || isNaN(z1) || z1 < 300 || z1 > 1500) continue;

      const X = minX1 + (c + 0.5) * (spanX1 / W1);
      if (X < minX2 || X > maxX2) continue;

      const normX = (X - minX2) / spanX2 * (W2 - 1);
      if (normX < 0 || normX > W2 - 1) continue;
      const c0 = Math.floor(normX);
      const c1 = Math.min(W2 - 1, c0 + 1);
      const fx = normX - c0;

      const z00 = pastRaster[pastRowOffset0 + c0];
      const z01 = pastRaster[pastRowOffset0 + c1];
      const z10 = pastRaster[pastRowOffset1 + c0];
      const z11 = pastRaster[pastRowOffset1 + c1];

      const v00 = (z00 != null && !isNaN(z00) && z00 >= 300 && z00 <= 1500);
      const v01 = (z01 != null && !isNaN(z01) && z01 >= 300 && z01 <= 1500);
      const v10 = (z10 != null && !isNaN(z10) && z10 >= 300 && z10 <= 1500);
      const v11 = (z11 != null && !isNaN(z11) && z11 >= 300 && z11 <= 1500);

      let z2;
      if (v00 && v01 && v10 && v11) {
        z2 = (1 - fx) * (1 - fy) * z00 + fx * (1 - fy) * z01 + (1 - fx) * fy * z10 + fx * fy * z11;
      } else if (v00) {
        z2 = z00;
      } else {
        continue;
      }

      diffs[idx] = z1 - z2;
      validMask[idx] = 1;
      currentElevs[idx] = z1;
      pastElevs[idx] = z2;
    }
  }

  const extent = new Extent(giroCrs, currentBbox[0], currentBbox[2], currentBbox[1], currentBbox[3]);

  state.cachedDiffHeatmapData = {
    width: W1,
    height: H1,
    bbox: currentBbox,
    extent,
    diffs,
    validMask,
    currentElevs,
    pastElevs,
    pastSurveyKey
  };

  if (!state.diffCanvas) {
    state.diffCanvas = document.createElement("canvas");
  }
  state.diffCanvas.width = W1;
  state.diffCanvas.height = H1;

  return state.cachedDiffHeatmapData;
}

/** Compute total-map sub-meter ΔZ difference grid from S3 GeoTIFF rasters */
export async function computeDifferenceHeatmap(pastSurveyKey) {
  const ibmHeatmapLoadingIndicator = document.getElementById("ibmHeatmapLoadingIndicator");
  const ibmHeatmapLoadingText = document.getElementById("ibmHeatmapLoadingText");
  const btnIbmComputeHeatmap = document.getElementById("btnIbmComputeHeatmap");
  const ibmHeatmapMinInput = document.getElementById("ibmHeatmapMinInput");
  const ibmHeatmapMaxInput = document.getElementById("ibmHeatmapMaxInput");
  const ibmHeatmapFiltersContainer = document.getElementById("ibmHeatmapFiltersContainer");
  const btnIbmClearHeatmap = document.getElementById("btnIbmClearHeatmap");

  try {
    if (ibmHeatmapLoadingIndicator) ibmHeatmapLoadingIndicator.classList.remove("hidden");
    if (ibmHeatmapLoadingText) ibmHeatmapLoadingText.textContent = "Connecting to S3 DTM Cloud-Optimized GeoTIFFs...";
    if (btnIbmComputeHeatmap) btnIbmComputeHeatmap.disabled = true;

    await ensureDiffHeatmapData(pastSurveyKey, text => {
      if (ibmHeatmapLoadingText) ibmHeatmapLoadingText.textContent = text;
    });

    if (ibmHeatmapMinInput) ibmHeatmapMinInput.value = "1.0";
    if (ibmHeatmapMaxInput) ibmHeatmapMaxInput.value = "50.0";

    renderDifferenceHeatmapCanvas("all", 1.0, 50.0);
    await refreshDiffLayerOnMap();

    // Compute Volumetric Audit Metrics (Default T = 0.5m)
    const thresholdInput = document.getElementById("ibmDetectionThresholdInput");
    const initThreshold = thresholdInput ? (parseFloat(thresholdInput.value) || 0.5) : 0.5;
    const volMetrics = computeVolumetricMetrics(initThreshold);
    renderVolumetricAuditCard(volMetrics);

    // MUTUAL EXCLUSIVITY: Hide vector polygon boundaries so only continuous heatmap shows
    state.isIbmZonesVisible = false;
    updateIbmZonesSvg();

    if (ibmHeatmapFiltersContainer) ibmHeatmapFiltersContainer.classList.remove("hidden");
    if (btnIbmClearHeatmap) btnIbmClearHeatmap.classList.remove("hidden");

    document.querySelectorAll(".ibm-filter-pill").forEach(p => {
      p.classList.toggle("active", p.getAttribute("data-filter") === "all");
    });

  } catch (err) {
    console.error("Error computing difference heatmap:", err);
    await showCustomAlert(`Failed to compute heatmap: ${err.message}`, "Heatmap Calculation Error", "error");
  } finally {
    if (ibmHeatmapLoadingIndicator) ibmHeatmapLoadingIndicator.classList.add("hidden");
    if (btnIbmComputeHeatmap) btnIbmComputeHeatmap.disabled = false;
  }
}

/**
 * Dedicated Autonomous Cut & Fill Mining Volumes Identifier (Vector Zones)
 * Renders ONLY crisp, glowing vector polygon boundaries directly over the clean satellite orthophoto.
 */
export async function computeMiningVolumes(pastSurveyKey) {
  const zonesLoadingIndicator = document.getElementById("ibmZonesLoadingIndicator");
  const zonesLoadingText = document.getElementById("ibmZonesLoadingText");
  const btnDetectZones = document.getElementById("btnIbmDetectZones");
  const btnClearZones = document.getElementById("btnIbmClearZones");
  const zonesContainer = document.getElementById("ibmZonesContainer");

  try {
    if (zonesLoadingIndicator) zonesLoadingIndicator.classList.remove("hidden");
    if (zonesLoadingText) zonesLoadingText.textContent = "Connecting to S3 DTM Cloud-Optimized GeoTIFFs...";
    if (btnDetectZones) btnDetectZones.disabled = true;

    // MUTUAL EXCLUSIVITY: Remove difference heatmap layer so terrain is 100% clean natural orthophoto!
    if (state.diffLayer && state.map) {
      try { state.map.removeLayer(state.diffLayer); } catch (e) {}
      state.diffLayer = null;
      state.diffSource = null;
      state.instance.notifyChange();
    }

    await ensureDiffHeatmapData(pastSurveyKey, text => {
      if (zonesLoadingText) zonesLoadingText.textContent = text;
    });

    if (zonesLoadingText) zonesLoadingText.textContent = "Extracting Cut & Fill polygons & eliminating noise...";

    // Auto-detect spatial Cut & Fill vector zones with active height threshold
    const zoneThreshold = state.ibmZoneThreshold != null ? state.ibmZoneThreshold : 1.5;
    detectCutFillZones(state.cachedDiffHeatmapData, { threshold: zoneThreshold, minArea: 500, minVolume: 250 });

    state.isIbmZonesVisible = true;
    updateIbmZonesSvg();
    renderIbmZonesList();

    if (zonesContainer) zonesContainer.classList.remove("hidden");
    if (btnClearZones) btnClearZones.classList.remove("hidden");

  } catch (err) {
    console.error("Error identifying mining volumes:", err);
    await showCustomAlert(`Failed to identify volumes: ${err.message}`, "Volume Detection Error", "error");
  } finally {
    if (zonesLoadingIndicator) zonesLoadingIndicator.classList.add("hidden");
    if (btnDetectZones) btnDetectZones.disabled = false;
  }
}

/**
 * Renders the detected Cut/Fill zones list inside the IBM left panel.
 */
export function renderIbmZonesList() {
  const container = document.getElementById("ibmZonesContainer");
  const countBadge = document.getElementById("ibmZonesCountBadge");
  const cardsList = document.getElementById("ibmZonesCardsList");
  const presetLabel = document.getElementById("ibmActivePresetLabel");
  if (!container || !cardsList) return;

  const zones = state.ibmDetectedZones || [];
  if (zones.length === 0) {
    container.classList.add("hidden");
    return;
  }

  container.classList.remove("hidden");
  const filter = state.ibmZoneFilter || "all";
  const filtered = zones.filter(z => {
    if (filter === "cut") return z.type === "cut";
    if (filter === "fill") return z.type === "fill";
    return true;
  });

  const cutCount = filtered.filter(z => z.type === "cut").length;
  const fillCount = filtered.filter(z => z.type === "fill").length;

  if (countBadge) {
    countBadge.textContent = `${cutCount} Cut, ${fillCount} Fill`;
  }

  // Clipped KML/ROI Scope Badge
  const clippedBadge = document.getElementById("ibmZonesClippedBadge");
  if (clippedBadge) {
    clippedBadge.classList.toggle("hidden", !state.ibmZonesClipped);
  }

  // Live Cut vs Fill KPI Summary Strip
  const sumCut = filtered.filter(z => z.type === "cut").reduce((acc, z) => acc + (z.volume || 0), 0);
  const sumFill = filtered.filter(z => z.type === "fill").reduce((acc, z) => acc + (z.volume || 0), 0);
  const sumNet = sumCut - sumFill;
  const fmtVol = (v) => {
    const abs = Math.abs(v);
    if (abs >= 1e6) return `${(abs / 1e6).toFixed(2)}M m³`;
    if (abs >= 1e3) return `${(abs / 1e3).toFixed(1)}k m³`;
    return `${Math.round(abs)} m³`;
  };
  const sumCutEl = document.getElementById("ibmZonesSumCut");
  const sumFillEl = document.getElementById("ibmZonesSumFill");
  const sumNetEl = document.getElementById("ibmZonesSumNet");
  if (sumCutEl) sumCutEl.textContent = `+${fmtVol(sumCut)}`;
  if (sumFillEl) sumFillEl.textContent = `-${fmtVol(sumFill)}`;
  if (sumNetEl) {
    sumNetEl.textContent = `${sumNet >= 0 ? "+" : "-"}${fmtVol(sumNet)}`;
    sumNetEl.style.color = sumNet >= 0 ? "#7c3aed" : "#dc2626";
  }

  if (presetLabel) {
    const p = state.ibmZonePreset || "1000m";
    if (p === "top5") presetLabel.textContent = "Top 5 Major";
    else if (p === "top10") presetLabel.textContent = "Top 10 Major";
    else if (p === "1000m") presetLabel.textContent = "≥ 1,000 m²";
    else if (p === "2500m") presetLabel.textContent = "≥ 2,500 m²";
    else if (p === "all") presetLabel.textContent = "All Detected";
    else if (p === "custom") presetLabel.textContent = `≥ ${state.ibmMinAreaFilter || 1000} m²`;
  }

  const selectedId = state.selectedIbmZone?.id || null;

  cardsList.innerHTML = filtered.map(z => {
    const isCut = z.type === "cut";
    const isSelected = selectedId === z.id;
    const borderCol = isSelected
      ? (isCut ? "#7c3aed" : "#dc2626")
      : (isCut ? "rgba(124, 58, 237, 0.25)" : "rgba(220, 38, 38, 0.25)");
    const bgCol = isSelected
      ? (isCut ? "rgba(124, 58, 237, 0.12)" : "rgba(220, 38, 38, 0.12)")
      : "#ffffff";
    const badgeBg = isCut ? "#7c3aed" : "#dc2626";
    const sign = isCut ? "+" : "-";

    return `
      <div class="ibm-zone-card ${isSelected ? 'active' : ''}" data-zone-id="${z.id}" style="display: flex; flex-direction: column; gap: 4px; padding: 7px 10px; background: ${bgCol}; border: 1.5px solid ${borderCol}; border-radius: 8px; cursor: pointer; transition: all 0.15s ease;">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 4px;">
          <strong style="font-size: 11px; color: #1e293b; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${z.title}</strong>
          <div style="display: flex; align-items: center; gap: 4px; flex-shrink: 0;">
            <span class="ibm-zone-card-actions" style="display: flex; gap: 2px; opacity: ${isSelected ? '1' : '0'}; transition: opacity 0.15s;">
              <button type="button" class="btn-card-fly-zone" data-zone-id="${z.id}" title="Fly To Zone" style="background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 4px; padding: 1px 4px; font-size: 9.5px; cursor: pointer;">🎯</button>
              <button type="button" class="btn-card-kml-zone" data-zone-id="${z.id}" title="Export Zone KML" style="background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 4px; padding: 1px 4px; font-size: 9.5px; cursor: pointer;">🗺️</button>
            </span>
            <span style="font-size: 8.5px; font-weight: 700; color: white; background: ${badgeBg}; padding: 1px 5px; border-radius: 4px;">${z.type.toUpperCase()}</span>
          </div>
        </div>
        <div style="display: flex; justify-content: space-between; align-items: center; font-size: 10.5px; color: #64748b;">
          <span><strong style="color: ${isCut ? '#7c3aed' : '#dc2626'};">${sign}${Number(z.volume).toLocaleString("en-US", { maximumFractionDigits: 0 })} m³</strong></span>
          <span><strong>${Number(z.area).toLocaleString("en-US", { maximumFractionDigits: 0 })} m²</strong></span>
          <span style="font-size: 9.5px; font-weight: 700; color: #334155; background: #f1f5f9; padding: 1px 5px; border-radius: 4px;">${sign}${z.maxRelief.toFixed(1)}m</span>
        </div>
      </div>
    `;
  }).join("");

  cardsList.querySelectorAll(".ibm-zone-card").forEach(c => {
    c.addEventListener("click", (e) => {
      if (e.target.closest(".btn-card-fly-zone") || e.target.closest(".btn-card-kml-zone")) return;
      const zId = c.getAttribute("data-zone-id");
      const zone = zones.find(z => z.id === zId);
      if (zone) {
        selectIbmZone(zone, true);
        renderIbmZonesList();
      }
    });
  });

  cardsList.querySelectorAll(".btn-card-fly-zone").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const zId = btn.getAttribute("data-zone-id");
      const zone = zones.find(z => z.id === zId);
      if (zone) flyToIbmZone(zone);
    });
  });

  cardsList.querySelectorAll(".btn-card-kml-zone").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const zId = btn.getAttribute("data-zone-id");
      const zone = zones.find(z => z.id === zId);
      if (zone) exportZoneToKml(zone);
    });
  });
}

/** Initialize IBM Multi-Temporal suite UI listeners */
export function initHeatmapUI() {
  const btnIbmStartProfile = document.getElementById("btnIbmStartProfile");
  const btnIbmStartProfileText = document.getElementById("btnIbmStartProfileText");
  const btnIbmClearProfile = document.getElementById("btnIbmClearProfile");
  const ibmProfilePastSurveySelect = document.getElementById("ibmProfilePastSurveySelect");
  const btnIbmComputeHeatmap = document.getElementById("btnIbmComputeHeatmap");
  const btnIbmClearHeatmap = document.getElementById("btnIbmClearHeatmap");
  const ibmHeatmapPastSurveySelect = document.getElementById("ibmHeatmapPastSurveySelect");
  const ibmHeatmapFiltersContainer = document.getElementById("ibmHeatmapFiltersContainer");
  const ibmHeatmapMinInput = document.getElementById("ibmHeatmapMinInput");
  const ibmHeatmapMaxInput = document.getElementById("ibmHeatmapMaxInput");
  const btnIbmApplyCustomFilter = document.getElementById("btnIbmApplyCustomFilter");
  const ibmHeatmapOpacitySlider = document.getElementById("ibmHeatmapOpacitySlider");
  const ibmHeatmapOpacityValue = document.getElementById("ibmHeatmapOpacityValue");

  populateIbmSurveys();

  btnIbmStartProfile?.addEventListener("click", async () => {
    const selectedSurvey = ibmProfilePastSurveySelect?.value;
    if (!selectedSurvey) {
      await showCustomAlert("Please select a past survey from the dropdown to compare against.", "Survey Required", "warning");
      return;
    }

    resetRoiState();
    clearAllLeftPanelState(true);

    state.isIbmProfileComparison = true;
    state.ibmComparisonPastSurveyKey = selectedSurvey;
    state.currentProfileComparisonData = null;
    state.measureState = "SELECTING";
    state.measureMode = "PROFILE";
    setLiveGuidance("📐", `Path Profile Comparison against ${selectedSurvey}: Click to place start point, then drag or tap end point.`);
    window.measureHasFirstTap = false;
    if (state.controls) state.controls.enabled = false;
    document.body.classList.add("roi-selecting");

    if (btnIbmStartProfileText) btnIbmStartProfileText.textContent = "Drawing... Click 2 Points";
    if (btnIbmClearProfile) btnIbmClearProfile.classList.remove("hidden");
    clearMeasure();
  });

  ibmProfilePastSurveySelect?.addEventListener("change", () => {
    const selected = ibmProfilePastSurveySelect.value;
    if (selected) {
      state.isIbmProfileComparison = true;
      state.ibmComparisonPastSurveyKey = selected;
      if (btnIbmClearProfile) btnIbmClearProfile.classList.remove("hidden");
      if (state.currentProfileData && state.currentProfileData.length > 0) {
        updateElevationProfile();
      }
    } else {
      clearIbmProfileComparison();
    }
  });

  btnIbmClearProfile?.addEventListener("click", clearIbmProfileComparison);

  btnIbmComputeHeatmap?.addEventListener("click", async () => {
    const selectedSurvey = ibmHeatmapPastSurveySelect?.value;
    if (!selectedSurvey) {
      await showCustomAlert("Please select a base past survey from the dropdown.", "Past Survey Required", "warning");
      return;
    }
    await computeDifferenceHeatmap(selectedSurvey);
  });

  btnIbmClearHeatmap?.addEventListener("click", () => {
    if (state.diffLayer && state.map) {
      try { state.map.removeLayer(state.diffLayer); } catch (e) {}
      state.diffLayer = null;
      state.diffSource = null;
      state.instance.notifyChange();
    }
    if (ibmHeatmapFiltersContainer) ibmHeatmapFiltersContainer.classList.add("hidden");
    if (btnIbmClearHeatmap) btnIbmClearHeatmap.classList.add("hidden");
    const floatingHud = document.getElementById("heatmapFloatingHud");
    if (floatingHud) floatingHud.classList.add("hidden");
    const volCard = document.getElementById("ibmVolumetricAuditCard");
    if (volCard) volCard.classList.add("hidden");
  });

  ibmHeatmapOpacitySlider?.addEventListener("input", (e) => {
    const val = parseInt(e.target.value, 10);
    if (ibmHeatmapOpacityValue) ibmHeatmapOpacityValue.textContent = `${val}%`;
    if (state.diffLayer) {
      state.diffLayer.opacity = val / 100;
      state.instance.notifyChange(state.diffLayer);
    }
  });

  btnIbmApplyCustomFilter?.addEventListener("click", async () => {
    if (!state.cachedDiffHeatmapData) return;
    const minVal = Math.max(0, parseFloat(ibmHeatmapMinInput?.value) || 0);
    const maxVal = Math.max(minVal, parseFloat(ibmHeatmapMaxInput?.value) || 100);

    document.querySelectorAll(".ibm-filter-pill").forEach(p => p.classList.remove("active"));
    renderDifferenceHeatmapCanvas("custom", minVal, maxVal);
    await refreshDiffLayerOnMap();
  });

  [ibmHeatmapMinInput, ibmHeatmapMaxInput].forEach(inp => {
    inp?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        btnIbmApplyCustomFilter?.click();
      }
    });
  });

  document.querySelectorAll(".ibm-filter-pill").forEach(pill => {
    pill.addEventListener("click", async () => {
      document.querySelectorAll(".ibm-filter-pill").forEach(p => p.classList.remove("active"));
      pill.classList.add("active");
      const filter = pill.getAttribute("data-filter") || "all";

      if (filter === "all") {
        if (ibmHeatmapMinInput) ibmHeatmapMinInput.value = "1.0";
        if (ibmHeatmapMaxInput) ibmHeatmapMaxInput.value = "50.0";
      } else if (filter === "1-2m") {
        if (ibmHeatmapMinInput) ibmHeatmapMinInput.value = "1.0";
        if (ibmHeatmapMaxInput) ibmHeatmapMaxInput.value = "2.0";
      } else if (filter === "2-5m") {
        if (ibmHeatmapMinInput) ibmHeatmapMinInput.value = "2.0";
        if (ibmHeatmapMaxInput) ibmHeatmapMaxInput.value = "5.0";
      } else if (filter === "5m+") {
        if (ibmHeatmapMinInput) ibmHeatmapMinInput.value = "5.0";
        if (ibmHeatmapMaxInput) ibmHeatmapMaxInput.value = "50.0";
      } else if (filter === "cut") {
        if (ibmHeatmapMinInput) ibmHeatmapMinInput.value = "1.0";
        if (ibmHeatmapMaxInput) ibmHeatmapMaxInput.value = "50.0";
      } else if (filter === "fill") {
        if (ibmHeatmapMinInput) ibmHeatmapMinInput.value = "1.0";
        if (ibmHeatmapMaxInput) ibmHeatmapMaxInput.value = "50.0";
      }

      const minVal = parseFloat(ibmHeatmapMinInput?.value) || 1.0;
      const maxVal = parseFloat(ibmHeatmapMaxInput?.value) || 50.0;
      renderDifferenceHeatmapCanvas(filter, minVal, maxVal);
      await refreshDiffLayerOnMap();
    });
  });

  // Mining Volumetric Audit (DoD) Event Listeners
  const btnIbmRecalcVolume = document.getElementById("btnIbmRecalcVolume");
  const ibmDetectionThresholdInput = document.getElementById("ibmDetectionThresholdInput");
  btnIbmRecalcVolume?.addEventListener("click", () => {
    const threshVal = parseFloat(ibmDetectionThresholdInput?.value);
    const safeThresh = (!isNaN(threshVal) && threshVal > 0) ? threshVal : 0.5;
    const metrics = computeVolumetricMetrics(safeThresh);
    renderVolumetricAuditCard(metrics);
  });

  const btnIbmDownloadVolumePdf = document.getElementById("btnIbmDownloadVolumePdf");
  btnIbmDownloadVolumePdf?.addEventListener("click", () => {
    const metrics = state.cachedDiffHeatmapData?.volumetricMetrics;
    if (!metrics) {
      showCustomAlert("Please compute difference heatmap first before exporting volumetric report.", "No Data Available", "warning");
      return;
    }
    generateMiningVolumePDFReport(metrics);
  });

  // TOOL 3: Dedicated Identify Mining Volumes Event Listeners
  const btnIbmDetectZones = document.getElementById("btnIbmDetectZones");
  const btnIbmClearZones = document.getElementById("btnIbmClearZones");
  const ibmZonesPastSurveySelect = document.getElementById("ibmZonesPastSurveySelect");

  btnIbmDetectZones?.addEventListener("click", async () => {
    const selectedSurvey = ibmZonesPastSurveySelect?.value || ibmHeatmapPastSurveySelect?.value;
    if (!selectedSurvey) {
      await showCustomAlert("Please select a past survey from the dropdown to identify mining volumes.", "Survey Required", "warning");
      return;
    }
    await computeMiningVolumes(selectedSurvey);
  });

  btnIbmClearZones?.addEventListener("click", () => {
    state.ibmDetectedZones = [];
    state.selectedIbmZone = null;
    state.isIbmZonesVisible = false;
    updateIbmZonesSvg();
    const zonesContainer = document.getElementById("ibmZonesContainer");
    if (zonesContainer) zonesContainer.classList.add("hidden");
    if (btnIbmClearZones) btnIbmClearZones.classList.add("hidden");

    // Close zone view in unified info panel if currently open
    const infoPanel = document.getElementById("unifiedInfoPanel");
    const zoneView = document.getElementById("infoViewIbmZone");
    if (infoPanel && zoneView && !zoneView.classList.contains("hidden")) {
      infoPanel.classList.add("hidden");
    }
  });

  // IBM Auto-Detected Cut/Fill Zones Filter Pills (Type: All, Cut, Fill)
  document.querySelectorAll(".ibm-zone-filter-pill").forEach(pill => {
    pill.addEventListener("click", () => {
      document.querySelectorAll(".ibm-zone-filter-pill").forEach(p => {
        p.classList.remove("active");
        p.style.background = "white";
        const f = p.getAttribute("data-zone-filter");
        p.style.color = f === "cut" ? "#7c3aed" : (f === "fill" ? "#dc2626" : "#475569");
        p.style.borderColor = "#cbd5e1";
      });
      pill.classList.add("active");
      pill.style.background = "#7c3aed";
      pill.style.color = "white";
      pill.style.borderColor = "#7c3aed";

      const f = pill.getAttribute("data-zone-filter") || "all";
      state.ibmZoneFilter = f;
      applyIbmZoneFilters();
    });
  });

  // IBM Zone Display Presets (Top 5, Top 10, >=1000m², >=2500m², All)
  document.querySelectorAll(".ibm-zone-preset-pill").forEach(pill => {
    pill.addEventListener("click", () => {
      document.querySelectorAll(".ibm-zone-preset-pill").forEach(p => {
        p.classList.remove("active");
        p.style.background = "white";
        p.style.color = "#475569";
        p.style.borderColor = "#cbd5e1";
      });
      pill.classList.add("active");
      pill.style.background = "#7c3aed";
      pill.style.color = "white";
      pill.style.borderColor = "#7c3aed";

      const preset = pill.getAttribute("data-preset") || "top10";
      state.ibmZonePreset = preset;
      applyIbmZoneFilters();
    });
  });

  // IBM Zone Height / Relief Presets (>=1.0m, >=1.5m, >=2.0m, custom)
  const zoneHeightPills = document.querySelectorAll(".ibm-zone-height-pill");
  const zoneMinHeightInput = document.getElementById("ibmZoneMinHeightInput");
  const btnApplyZoneHeight = document.getElementById("btnIbmApplyZoneHeightFilter");
  const ibmActiveHeightLabel = document.getElementById("ibmActiveHeightLabel");

  const applyZoneThreshold = (heightVal) => {
    const val = Math.max(0.2, parseFloat(heightVal) || 1.5);
    state.ibmZoneThreshold = val;

    if (zoneMinHeightInput) zoneMinHeightInput.value = val;

    if (ibmActiveHeightLabel) {
      if (val === 1.0) ibmActiveHeightLabel.textContent = "≥ 1.0m (Standard)";
      else if (val === 1.5) ibmActiveHeightLabel.textContent = "≥ 1.5m (Stockpiles)";
      else if (val === 2.5) ibmActiveHeightLabel.textContent = "≥ 2.5m (Benches & Dumps)";
      else if (val === 5.0) ibmActiveHeightLabel.textContent = "≥ 5.0m (Major Peaks)";
      else ibmActiveHeightLabel.textContent = `≥ ${val.toFixed(1)}m`;
    }

    zoneHeightPills.forEach(p => {
      const h = parseFloat(p.getAttribute("data-height"));
      if (Math.abs(h - val) < 0.05) {
        p.classList.add("active");
        p.style.background = "#7c3aed";
        p.style.color = "white";
        p.style.borderColor = "#7c3aed";
      } else {
        p.classList.remove("active");
        p.style.background = "white";
        p.style.color = h >= 5.0 ? "#7c3aed" : "#475569";
        p.style.borderColor = "#cbd5e1";
      }
    });

    if (state.cachedDiffHeatmapData) {
      detectCutFillZones(state.cachedDiffHeatmapData, { threshold: val });
      renderIbmZonesList();
    }
  };

  zoneHeightPills.forEach(pill => {
    pill.addEventListener("click", () => {
      const h = parseFloat(pill.getAttribute("data-height")) || 1.5;
      applyZoneThreshold(h);
    });
  });

  btnApplyZoneHeight?.addEventListener("click", () => {
    const h = parseFloat(zoneMinHeightInput?.value) || 1.5;
    applyZoneThreshold(h);
  });

  zoneMinHeightInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const h = parseFloat(zoneMinHeightInput?.value) || 1.5;
      applyZoneThreshold(h);
    }
  });

  // IBM Zone Custom Min-Area Filter
  const btnApplyZoneArea = document.getElementById("btnIbmApplyZoneAreaFilter");
  const zoneMinAreaInput = document.getElementById("ibmZoneMinAreaInput");
  const handleApplyZoneArea = () => {
    const areaVal = Math.max(50, parseFloat(zoneMinAreaInput?.value) || 1000);
    state.ibmMinAreaFilter = areaVal;
    state.ibmZonePreset = "custom";
    document.querySelectorAll(".ibm-zone-preset-pill").forEach(p => {
      p.classList.remove("active");
      p.style.background = "white";
      p.style.color = "#475569";
      p.style.borderColor = "#cbd5e1";
    });
    applyIbmZoneFilters();
  };

  btnApplyZoneArea?.addEventListener("click", handleApplyZoneArea);
  zoneMinAreaInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") handleApplyZoneArea();
  });

  const toggleShowZones = document.getElementById("ibmToggleShowZones");
  toggleShowZones?.addEventListener("change", (e) => {
    state.isIbmZonesVisible = e.target.checked;
    updateIbmZonesSvg();
  });

  // Sort, Badge Mode, Isolate & Batch Export Controls
  const ibmZoneSortSelect = document.getElementById("ibmZoneSortSelect");
  ibmZoneSortSelect?.addEventListener("change", (e) => {
    state.ibmZoneSortBy = e.target.value || "volume";
    applyIbmZoneFilters();
  });

  const btnToggleZoneBadgeVol = document.getElementById("btnToggleZoneBadgeVol");
  btnToggleZoneBadgeVol?.addEventListener("click", () => {
    const isCompact = state.ibmZoneBadgeMode === "compact";
    state.ibmZoneBadgeMode = isCompact ? "compact_vol" : "compact";
    btnToggleZoneBadgeVol.textContent = isCompact ? "ID + Vol" : "ID Only";
    btnToggleZoneBadgeVol.style.background = isCompact ? "#7c3aed" : "white";
    btnToggleZoneBadgeVol.style.color = isCompact ? "white" : "#475569";
    btnToggleZoneBadgeVol.style.borderColor = isCompact ? "#7c3aed" : "#cbd5e1";
    updateIbmZonesSvg();
  });

  const btnToggleZoneIsolate = document.getElementById("btnToggleZoneIsolate");
  btnToggleZoneIsolate?.addEventListener("click", () => {
    state.ibmZoneIsolateSelected = !state.ibmZoneIsolateSelected;
    const active = state.ibmZoneIsolateSelected;
    btnToggleZoneIsolate.style.background = active ? "#7c3aed" : "white";
    btnToggleZoneIsolate.style.color = active ? "white" : "#475569";
    btnToggleZoneIsolate.style.borderColor = active ? "#7c3aed" : "#cbd5e1";
    updateIbmZonesSvg();
  });

  document.getElementById("btnExportAllZonesKml")?.addEventListener("click", () => {
    exportAllZonesToKml();
  });

  document.getElementById("btnExportAllZonesPdf")?.addEventListener("click", () => {
    exportAllZonesToPdf();
  });

  // Attach to window
  window.populateIbmSurveys = populateIbmSurveys;
  window.clearIbmProfileComparison = clearIbmProfileComparison;
  window.computeDifferenceHeatmap = computeDifferenceHeatmap;
  window.computeMiningVolumes = computeMiningVolumes;
  window.renderIbmZonesList = renderIbmZonesList;
  window.applyIbmZoneFilters = applyIbmZoneFilters;
}
