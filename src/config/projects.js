// src/config/projects.js
// Dedicated Project Catalog & Dynamic Survey Resolution
// Easy to extend with new projects: simply add a new config object or call registerProject().
// A survey can add GeoJSON layers with topography: [{ name: "Roads", url: "./roads.geojson", color: "#536377" }].

export const chattibhariatuConfig = {
  id: "chattibhariatu_project",
  folderName: "Chattibhariatu",
  surveys: {
    may_2026: {
      elevationUrl: "./projects/Chattibhariatu/surveys/may_2026/DTM_cloudoptimised.tif",
      orthoUrl: "./projects/Chattibhariatu/surveys/may_2026/Ortho_CO.tif",
      extent: [9467845.7636, 9473006.4487, 2721268.4801, 2724489.7791],
      zOffset: 429,
      displayName: "May 2026",
    },
    june_2026: {
      elevationUrl: "./projects/Chattibhariatu/surveys/june_2026/DTM_CO_mercator.tif",
      orthoUrl: "./projects/Chattibhariatu/surveys/june_2026/Ortho_CO_5cm_mercator.tif",
      extent: [9467997.87, 9472740.19, 2721372.36, 2724281.32],
      zOffset: 432.0,
      displayName: "June 2026",
    },
    july_2026: {
      elevationUrl: "./projects/Chattibhariatu/surveys/july_2026/DTM_CO.tif",
      orthoUrl: "./projects/Chattibhariatu/surveys/july_2026/Ortho_CO.tif",
      extent: [9468023.88, 9472680.48, 2721355.34, 2724299.87],
      zOffset: 436.4,
      displayName: "July 2026",
    },
    august_2026: {
      elevationUrl: "./projects/Chattibhariatu/surveys/august_2026/DTM_CO.tif",
      orthoUrl: "./projects/Chattibhariatu/surveys/august_2026/Ortho_CO.tif",
      extent: [9468040.67, 9472665.87, 2721360.00, 2724320.30],
      zOffset: 436.0,
      displayName: "August 2026",
    },
    september_2026: {
      elevationUrl: "./projects/Chattibhariatu/surveys/september_2026/DTM_CO.tif",
      orthoUrl: "./projects/Chattibhariatu/surveys/september_2026/Ortho_CO.tif",
      extent: [9467937.20, 9472761.00, 2721391.00, 2724470.00],
      zOffset: 432.0,
      displayName: "September 2026",
    },
    october_2026: {
      elevationUrl: "./projects/Chattibhariatu/surveys/october_2026/DTM-CO.tif",
      orthoUrl: "./projects/Chattibhariatu/surveys/october_2026/Ortho_CO.tif",
      extent: [9467993.08, 9472764.75, 2721407.00, 2724254.39],
      zOffset: 432.0,
      dbProjectId: "36",
      dbSurveyId: "58",
      displayName: "October 2026",
    },
    november_2026: {
      elevationUrl: "./projects/Chattibhariatu/surveys/November_2026/DTM_CO.tif",
      orthoUrl: "./projects/Chattibhariatu/surveys/November_2026/Ortho_CO.tif",
      extent: [9468019.98, 9472755.03, 2721328.37, 2724298.9],
      zOffset: 430.3,
      dbProjectId: "36",
      dbSurveyId: "59",
      displayName: "November 2026",
    },
  }
};

export const nhpdcConfig = {
  id: "nhpdc_project",
  folderName: "NHPDC",
  dbProjectId: "51",
  dbSurveyId: "54",
  surveys: {
    default: {
      elevationUrl: "./projects/NHPDC/DTM_Final_CO.tif",
      orthoUrl: "./projects/NHPDC/Ortho_CO_20cm.tif",
      extent: [10650229.73, 10662844.23, 3262029.95, 3273051.45],
      zOffset: 137.3,
      displayName: "NHPDC Default",
    },
    july_2026: {
      elevationUrl: "./projects/NHPDC/DTM_Final_CO.tif",
      orthoUrl: "./projects/NHPDC/Ortho_CO_20cm.tif",
      extent: [10650229.73, 10662844.23, 3262029.95, 3273051.45],
      zOffset: 137.3,
      displayName: "July 2026",
    }
  }
};

export const ahujaConfig = {
  id: "ahuja_project",
  folderName: "ahuja",
  surveys: {
    may_2026: {
      elevationUrl: "./projects/ahuja/surveys/may_2026/Ahuja_DTM_COG.tif",
      orthoUrl: "./projects/ahuja/surveys/may_2026/Ambuja_ortho.tif",
      extent: [8755723.1688, 8756317.9188, 1942412.3557, 1943215.8557],
      zOffset: 550,
      displayName: "May 2026",
    }
  }
};

export const satellitePhotogrammetryConfig = {
  id: "satellite_photogrammetry_project",
  folderName: "Satellite Photogrammetry",
  fillElevationHoles: true,
  defaultExaggeration: 2.5,
  clipWhiteBorder: false,
  surveys: {
    default: {
      elevationUrl: "./projects/Satellite%20Photogrammetry/DTM_CO.tif",
      orthoUrl: "./projects/Satellite%20Photogrammetry/Ortho_CO_10_12_v1_3band_COG.tif",
      extent: [600021.49, 612545.87, 5321081.35, 5331914.69],
      zOffset: 50.1,
      displayName: "Satellite Photogrammetry",
    }
  }
};

// ---------------------------------------------------------------------------
// Project registry
// ---------------------------------------------------------------------------
export const PROJECTS = {
  chattibhariatu_project: chattibhariatuConfig,
  chattibhariatu: chattibhariatuConfig,
  ahuja_project: ahujaConfig,
  ahuja: ahujaConfig,
  nhpdc_project: nhpdcConfig,
  nhpdc: nhpdcConfig,
  satellite_photogrammetry_project: satellitePhotogrammetryConfig,
  satellite_photogrammetry: satellitePhotogrammetryConfig,
  "satellite photogrammetry": satellitePhotogrammetryConfig,
  satellitephotogrammetry: satellitePhotogrammetryConfig,
};

/**
 * Register or override a project configuration at runtime with case-insensitive lookup aliases.
 * @param {string} id - Project key (e.g. 'my_mine_site').
 * @param {object} config - Project definition containing folderName and surveys.
 */
export function registerProject(id, config) {
  if (!id || !config) return;
  PROJECTS[id] = config;
  PROJECTS[id.toLowerCase()] = config;
}

/**
 * Parse URL query parameters (?project=...&survey=...) and resolve the active project/survey config.
 * Returns `{ notAvailable: true }` when an explicit `?survey=` is missing 3D data so stale surveys are never substituted.
 * @returns {object} Resolved project and survey configuration object.
 */
export function getActiveProjectConfig() {
  const urlParams = new URLSearchParams(window.location.search);
  const projectId = urlParams.get("project") || "chattibhariatu_project";
  const hasExplicitSurvey = urlParams.has("survey");

  const projectInfo = PROJECTS[projectId] || PROJECTS[projectId.toLowerCase()] || PROJECTS.chattibhariatu_project;
  const surveys = projectInfo.surveys || {};
  const isChatti = projectInfo === chattibhariatuConfig;
  const fallbackKey = isChatti ? "november_2026" : (Object.keys(surveys)[0] || "default");
  const rawSurveyId = urlParams.get("survey") || fallbackKey;
  const defaultSurvey = surveys["november_2026"] || surveys["october_2026"] || surveys["september_2026"] || surveys["august_2026"] || surveys["may_2026"] || surveys["default"] || Object.values(surveys)[0];

  // Smart survey lookup: matches "october", "october_2026", "september", "september_2026", etc.
  const cleanKey = rawSurveyId.toLowerCase().replace(/_2026$/, "");
  const surveyInfo = surveys[rawSurveyId]
    || surveys[rawSurveyId.toLowerCase()]
    || surveys[`${cleanKey}_2026`]
    || surveys[cleanKey]
    || (!isChatti ? surveys["default"] : null);

  // If the user explicitly requested a survey and no 3D data exists for it:
  // DO NOT fall back to previous surveys! Flag it as not available.
  if (hasExplicitSurvey && !surveyInfo) {
    return {
      ...projectInfo,
      notAvailable: true,
      surveyId: rawSurveyId,
      id: projectId,
      folderName: projectInfo.folderName || projectId,
    };
  }

  const activeSurvey = surveyInfo || defaultSurvey;
  return {
    ...projectInfo,
    notAvailable: false,
    workspaceSurveyId: Object.keys(surveys).find(key => surveys[key] === activeSurvey) || rawSurveyId,
    topography: activeSurvey?.topography ?? projectInfo.topography ?? [],
    dbProjectId: activeSurvey?.dbProjectId ?? projectInfo.dbProjectId ?? null,
    dbSurveyId: activeSurvey?.dbSurveyId ?? projectInfo.dbSurveyId ?? null,
    elevationUrl: activeSurvey?.elevationUrl,
    orthoUrl: activeSurvey?.orthoUrl,
    extent: activeSurvey?.extent || (defaultSurvey ? defaultSurvey.extent : [0, 0, 0, 0]),
    zOffset: (typeof activeSurvey?.zOffset === "number") ? activeSurvey.zOffset : (defaultSurvey ? defaultSurvey.zOffset : 0),
    fillElevationHoles: Boolean(activeSurvey?.fillElevationHoles ?? projectInfo.fillElevationHoles),
    defaultExaggeration: activeSurvey?.defaultExaggeration ?? projectInfo.defaultExaggeration ?? 1.0,
    clipWhiteBorder: activeSurvey?.clipWhiteBorder ?? projectInfo.clipWhiteBorder ?? true,
    id: projectId,
    folderName: projectInfo.folderName || projectId,
    surveyId: hasExplicitSurvey ? rawSurveyId : (activeSurvey === surveys[fallbackKey] ? fallbackKey : rawSurveyId),
    displayName: activeSurvey?.displayName || rawSurveyId.replace(/_/g, " ").replace(/\b\w/g, l => l.toUpperCase())
  };
}
