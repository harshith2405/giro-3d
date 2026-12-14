// src/services/miningReport.js
// Executive-Grade 3-Table Mining Volume Audit PDF Report Generator (Polygon Brand Styling)

import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { state } from "../core/state.js";

/**
 * Formats a numeric value with US comma grouping and fixed decimal precision.
 * @param {number|null|undefined} val - Number to format.
 * @param {number} [decimals=2] - Number of fractional digits.
 * @returns {string} Formatted numeric string, or `"0.00"` for null/NaN inputs.
 */
function formatNum(val, decimals = 2) {
  if (val == null || isNaN(val)) return "0.00";
  return Number(val).toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
}

/**
 * Generates and downloads a 2-page executive mining volume DoD audit PDF with in-situ, swell-factor,
 * and spatial heatmap sections. Uses ASCII arrows in the legend to avoid jsPDF font encoding bugs.
 * @param {Object} volData - Calculated volumetric metrics object.
 * @returns {jsPDF|null} The generated jsPDF document instance, or null if input is missing.
 */
export function generateMiningVolumePDFReport(volData) {
  if (!volData) {
    console.error("No volumetric audit data provided for PDF generation.");
    return null;
  }

  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4"
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  const currentSurvey = volData.currentSurveyName || state.activeProject?.displayName || "November 2026";
  const pastSurvey = volData.pastSurveyName || "Base Survey";
  const projectName = state.activeProject?.name || state.activeProject?.displayName || "Chatti Bariatu Coal Mining Project";
  const reportDate = new Date().toLocaleString();

  // Polygon Brand Color Palette (RGB)
  const POLYGON_PURPLE = [94, 25, 234];    // #5e19ea
  const POLYGON_VIOLET = [124, 58, 237];   // #7c3aed
  const SLATE_900 = [15, 23, 42];          // #0f172a
  const SLATE_600 = [71, 85, 105];         // #475569
  const BORDER_PURPLE = [221, 214, 254];   // #ddd6fe
  const BG_LIGHT_PURPLE = [245, 243, 255]; // #f5f3ff
  const TEXT_DARK = [15, 23, 42];

  // Core Volumetric Metrics from Multi-Temporal Difference Heatmap
  // In Colliery Leveling Logic:
  // CUT = Stockpiles, Waste Dumps & Mounds above surface (dZ > T) -> Volume to be cut to level even
  // FILL = Pit Voids, Benches & Trenches below surface (dZ < -T) -> Volume to be filled to level even
  // NET = CUT - FILL
  const threshold = volData.threshold || 0.5;
  const totalCut = volData.totalCutVol || 0;
  const totalFill = volData.totalFillVol || 0;
  const cutArea = volData.cutArea || 0;
  const fillArea = volData.fillArea || 0;
  const maxCut = volData.maxCutHeight || 0;
  const maxFill = volData.maxFillDepth || 0;

  const netVolume = volData.netVolume != null ? volData.netVolume : (totalCut - totalFill);
  const isNetDumped = netVolume >= 0;
  const absNet = Math.abs(netVolume);
  const netSign = netVolume >= 0 ? "+" : "-";

  // Swell / Expansion Factors: 1.0x, 1.1x, 1.2x
  // Net = Cut - Fill for each factor
  const cut100 = totalCut * 1.0;
  const fill100 = totalFill * 1.0;
  const net100 = cut100 - fill100;
  const net100Sign = net100 >= 0 ? "+" : "-";

  const cut110 = totalCut * 1.1;
  const fill110 = totalFill * 1.1;
  const net110 = cut110 - fill110;
  const net110Sign = net110 >= 0 ? "+" : "-";

  const cut120 = totalCut * 1.2;
  const fill120 = totalFill * 1.2;
  const net120 = cut120 - fill120;
  const net120Sign = net120 >= 0 ? "+" : "-";

  // -------------------------------------------------------------------------
  // PAGE 1: Header, Metadata & The 2 Core Volumetric Tables
  // -------------------------------------------------------------------------

  // 1. Top Header Banner
  doc.setFillColor(...SLATE_900);
  doc.rect(0, 0, pageWidth, 36, "F");

  // Polygon Brand Accent Stripe
  doc.setFillColor(...POLYGON_PURPLE);
  doc.rect(0, 36, pageWidth, 2.5, "F");

  // Title Text
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text("POLYGON GEOSPATIAL MINING AUDIT", pageWidth / 2, 16, { align: "center" });

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.setTextColor(203, 213, 225); // slate-300
  doc.text("Colliery Volumetric Reconciliation & Multi-Survey Material Balance", pageWidth / 2, 23, { align: "center" });

  doc.setFontSize(8);
  doc.setTextColor(148, 163, 184); // slate-400
  doc.text(`Official Mining Audit Document • Generated: ${reportDate}`, pageWidth / 2, 30, { align: "center" });

  // 2. Colliery & Survey Metadata Box
  autoTable(doc, {
    startY: 42,
    theme: "plain",
    styles: { fontSize: 8.5, cellPadding: 2, textColor: TEXT_DARK },
    body: [
      [
        { content: "Project / Colliery:", styles: { fontStyle: "bold", textColor: SLATE_600 } },
        { content: projectName, styles: { fontStyle: "bold", textColor: TEXT_DARK } },
        { content: "Coordinate System:", styles: { fontStyle: "bold", textColor: SLATE_600 } },
        { content: "EPSG:3395 (World Mercator)" }
      ],
      [
        { content: "Present Survey (Current):", styles: { fontStyle: "bold", textColor: SLATE_600 } },
        { content: currentSurvey, styles: { fontStyle: "bold", textColor: POLYGON_PURPLE } },
        { content: "Previous Survey (Base):", styles: { fontStyle: "bold", textColor: SLATE_600 } },
        { content: pastSurvey, styles: { fontStyle: "bold", textColor: [234, 88, 12] } }
      ],
      [
        { content: "Vertical Datum / Alignment:", styles: { fontStyle: "bold", textColor: SLATE_600 } },
        { content: "Ellipsoidal / Co-registered DTM" },
        { content: "Volumetric Basis:", styles: { fontStyle: "bold", textColor: SLATE_600 } },
        { content: `Difference Heatmap Grid (Detection Threshold T = ${threshold.toFixed(2)}m)`, styles: { fontStyle: "bold" } }
      ]
    ]
  });

  // -------------------------------------------------------------------------
  // 3. TABLE 1: Heatmap Volumetric Audit (Normal / In-Situ 1.0x)
  // -------------------------------------------------------------------------
  const startYTable1 = doc.lastAutoTable.finalY + 6;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10.5);
  doc.setTextColor(...POLYGON_PURPLE);
  doc.text("TABLE 1: HEATMAP VOLUMETRIC AUDIT (NORMAL / IN-SITU 1.0x)", 14, startYTable1);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...SLATE_600);
  doc.text(`Direct physical comparison showing terrain evolution from ${pastSurvey} to ${currentSurvey}. Net = Cut − Fill.`, 14, startYTable1 + 4);

  autoTable(doc, {
    startY: startYTable1 + 6,
    theme: "grid",
    headStyles: {
      fillColor: POLYGON_PURPLE,
      textColor: [255, 255, 255],
      fontStyle: "bold",
      fontSize: 8.5,
      cellPadding: 3
    },
    styles: {
      fontSize: 8,
      cellPadding: 3,
      textColor: TEXT_DARK,
      lineColor: BORDER_PURPLE,
      lineWidth: 0.2
    },
    head: [["Topographic Category", "Total Volume (m³)", "Changed Area (m²)", "Max Relief (m)", "Operational Colliery Status"]],
    body: [
      [
        { content: "Cut Volume (Stockpiles & Dumps)", styles: { fontStyle: "bold" } },
        { content: `${formatNum(totalCut)} m³`, styles: { fontStyle: "bold", halign: "right", textColor: POLYGON_VIOLET } },
        { content: `${formatNum(cutArea)} m²`, styles: { halign: "right" } },
        { content: `Max Height: ${maxCut.toFixed(2)} m`, styles: { halign: "center" } },
        "Stockpiles & overburden dumps sitting above surface to be cut to level even"
      ],
      [
        { content: "Fill Volume (Pit Voids & Excavation)", styles: { fontStyle: "bold" } },
        { content: `${formatNum(totalFill)} m³`, styles: { fontStyle: "bold", halign: "right", textColor: [185, 28, 28] } },
        { content: `${formatNum(fillArea)} m²`, styles: { halign: "right" } },
        { content: `Max Depth: ${maxFill.toFixed(2)} m`, styles: { halign: "center" } },
        "Excavated pit benches & voids below surface to be filled to level even"
      ],
      [
        { content: "NET VOLUME (Cut − Fill)", styles: { fontStyle: "bold", fillColor: BG_LIGHT_PURPLE } },
        { content: `${netSign}${formatNum(absNet)} m³`, styles: { fontStyle: "bold", halign: "right", textColor: isNetDumped ? [16, 185, 129] : [185, 28, 28], fillColor: BG_LIGHT_PURPLE } },
        { content: `${formatNum(cutArea + fillArea)} m²`, styles: { fontStyle: "bold", halign: "right", fillColor: BG_LIGHT_PURPLE } },
        { content: "—", styles: { halign: "center", fillColor: BG_LIGHT_PURPLE } },
        { content: isNetDumped ? "Overall Volume Increased (Net Material Dumped / Accumulated)" : "Overall Volume Decreased (Net Material Excavated / Mined Out)", styles: { fontStyle: "bold", fillColor: BG_LIGHT_PURPLE } }
      ]
    ]
  });

  // Table 1 Engineering Assessment Callout Box
  const calloutY = doc.lastAutoTable.finalY + 3.5;
  doc.setFillColor(...BG_LIGHT_PURPLE);
  doc.setDrawColor(...POLYGON_PURPLE);
  doc.setLineWidth(0.4);
  doc.roundedRect(14, calloutY, pageWidth - 28, 14, 2, 2, "FD");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(...POLYGON_PURPLE);
  doc.text("ENGINEERING ASSESSMENT (SURVEY COMPARISON):", 18, calloutY + 5);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.8);
  doc.setTextColor(...TEXT_DARK);
  const conclusionText = `From ${pastSurvey} to ${currentSurvey}: Total Cut Volume is ${formatNum(totalCut)} m³ and Total Fill Volume is ${formatNum(totalFill)} m³. Net Volume (Cut − Fill) is ${netSign}${formatNum(absNet)} m³. This confirms that ${formatNum(absNet)} m³ has been ${isNetDumped ? "DUMPED (Volume Increased)" : "EXCAVATED (Volume Decreased)"} across the surveyed mine area.`;
  doc.text(conclusionText, 18, calloutY + 10.5);

  // -------------------------------------------------------------------------
  // 4. TABLE 2: Swell / Expansion Factor Accounting & Net Volume Comparison
  // -------------------------------------------------------------------------
  const startYTable2 = calloutY + 20;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10.5);
  doc.setTextColor(...SLATE_900);
  doc.text("TABLE 2: SWELL / EXPANSION FACTOR ACCOUNTING & NET VOLUME COMPARISON", 14, startYTable2);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...SLATE_600);
  doc.text("Evaluates Cut, Fill, and Net Volume (Cut − Fill) under 1.00x (Normal), 1.10x, and 1.20x expansion factors.", 14, startYTable2 + 4);

  autoTable(doc, {
    startY: startYTable2 + 6,
    theme: "grid",
    headStyles: {
      fillColor: SLATE_900,
      textColor: [255, 255, 255],
      fontStyle: "bold",
      fontSize: 8.5,
      cellPadding: 3
    },
    styles: {
      fontSize: 8,
      cellPadding: 3,
      textColor: TEXT_DARK,
      lineColor: BORDER_PURPLE,
      lineWidth: 0.2
    },
    head: [["Expansion Condition", "Factor", "Cut Volume (m³)", "Fill Volume (m³)", "Net Volume (Cut − Fill) (m³)", "Material Balance Status"]],
    body: [
      [
        { content: "Normal (In-Situ Solid)", styles: { fontStyle: "bold" } },
        "1.00x",
        { content: `${formatNum(cut100)} m³`, styles: { halign: "right" } },
        { content: `${formatNum(fill100)} m³`, styles: { halign: "right" } },
        { content: `${net100Sign}${formatNum(Math.abs(net100))} m³`, styles: { fontStyle: "bold", halign: "right", textColor: net100 >= 0 ? [16, 185, 129] : [185, 28, 28] } },
        net100 >= 0 ? "Pure in-situ solid dump accumulation" : "Pure in-situ solid pit excavation"
      ],
      [
        { content: "Moderate Swell (Coal & Shale)", styles: { fontStyle: "bold" } },
        "1.10x",
        { content: `${formatNum(cut110)} m³`, styles: { halign: "right", textColor: POLYGON_PURPLE } },
        { content: `${formatNum(fill110)} m³`, styles: { halign: "right", textColor: [185, 28, 28] } },
        { content: `${net110Sign}${formatNum(Math.abs(net110))} m³`, styles: { fontStyle: "bold", halign: "right", textColor: net110 >= 0 ? [16, 185, 129] : [185, 28, 28] } },
        "10% volume expansion (ripped coal & fractured shale)"
      ],
      [
        { content: "Standard Rock Swell (Blasted OB)", styles: { fontStyle: "bold" } },
        "1.20x",
        { content: `${formatNum(cut120)} m³`, styles: { halign: "right", textColor: POLYGON_PURPLE } },
        { content: `${formatNum(fill120)} m³`, styles: { halign: "right", textColor: [185, 28, 28] } },
        { content: `${net120Sign}${formatNum(Math.abs(net120))} m³`, styles: { fontStyle: "bold", halign: "right", textColor: net120 >= 0 ? [16, 185, 129] : [185, 28, 28] } },
        "20% rock bulking (blasted sandstone & overburden dumps)"
      ]
    ]
  });

  // Table 2 Comparative Statement
  const compY = doc.lastAutoTable.finalY + 3.5;
  doc.setFillColor(248, 250, 252); // slate-50
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.3);
  doc.roundedRect(14, compY, pageWidth - 28, 14, 2, 2, "FD");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(...SLATE_600);
  doc.text("ENGINEERING COMPARISON WITH SWELL FACTOR:", 18, compY + 5);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.8);
  doc.setTextColor(...TEXT_DARK);
  const compText = `With Normal Factor 1.00 (in-situ solid), Net Volume (Cut − Fill) is ${net100Sign}${formatNum(Math.abs(net100))} m³. If 1.10x expansion is considered, Net Volume is ${net110Sign}${formatNum(Math.abs(net110))} m³. If 1.20x standard rock swell is considered, Net Volume is ${net120Sign}${formatNum(Math.abs(net120))} m³.`;
  doc.text(compText, 18, compY + 10);

  // Page 1 Footer
  doc.setFontSize(7.5);
  doc.setTextColor(148, 163, 184);
  doc.text("Page 1 of 2 • Polygon Geospatial Mining Suite • Official Volumetric Audit", pageWidth / 2, pageHeight - 6, { align: "center" });

  // -------------------------------------------------------------------------
  // PAGE 2: Spatial Heatmap Snapshot & Official Sign-Off Block
  // -------------------------------------------------------------------------
  doc.addPage();

  // Mini Header Banner
  doc.setFillColor(...SLATE_900);
  doc.rect(0, 0, pageWidth, 18, "F");
  doc.setFillColor(...POLYGON_PURPLE);
  doc.rect(0, 18, pageWidth, 1.5, "F");

  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text("POLYGON MINING AUDIT REPORT • SPATIAL VISUALIZATION & SIGN-OFF", pageWidth / 2, 12, { align: "center" });

  // Spatial Heatmap Heading
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10.5);
  doc.setTextColor(...POLYGON_PURPLE);
  doc.text("SPATIAL ELEVATION DIFFERENCE (Delta Z) HEATMAP", 14, 26);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...SLATE_600);
  doc.text(`High-resolution aerial difference map displaying topographic changes between ${pastSurvey} and ${currentSurvey}.`, 14, 30.5);

  // Capture canvas image if available
  let heatmapImg = null;
  try {
    if (state.diffCanvas && state.diffCanvas.width > 0 && state.diffCanvas.height > 0) {
      heatmapImg = state.diffCanvas.toDataURL("image/png");
    }
  } catch (err) {
    console.warn("Could not capture diffCanvas snapshot for PDF:", err);
  }

  const imgY = 34;
  const imgWidth = 160;
  const imgHeight = 90;
  const imgX = (pageWidth - imgWidth) / 2;

  if (heatmapImg && heatmapImg.startsWith("data:image/png")) {
    try {
      doc.setDrawColor(...POLYGON_VIOLET);
      doc.setLineWidth(0.6);
      doc.rect(imgX - 0.5, imgY - 0.5, imgWidth + 1, imgHeight + 1, "S");
      doc.addImage(heatmapImg, "PNG", imgX, imgY, imgWidth, imgHeight);
    } catch (e) {
      console.warn("Failed to add heatmap image to PDF:", e);
    }
  } else {
    doc.setFillColor(...BG_LIGHT_PURPLE);
    doc.roundedRect(imgX, imgY, imgWidth, 40, 3, 3, "F");
    doc.setFont("helvetica", "italic");
    doc.setFontSize(9);
    doc.setTextColor(...POLYGON_PURPLE);
    doc.text("Spatial difference raster layer active in Polygon Geospatial 3D viewer.", pageWidth / 2, imgY + 22, { align: "center" });
  }

  // Legend bar under image (Strictly standard ASCII characters to avoid jsPDF font encoding bugs)
  const legY = imgY + imgHeight + 4;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.5);
  doc.setTextColor(185, 28, 28);
  doc.text("<- Red: Fill (Pit Voids to be Filled)", 25, legY);
  doc.setTextColor(...POLYGON_PURPLE);
  doc.text("Purple: Cut (Stockpiles & Dumps to be Cut) ->", pageWidth - 25, legY, { align: "right" });

  // Official Sign-Off Block
  const signOffY = pageHeight - 52;
  doc.setDrawColor(...BORDER_PURPLE);
  doc.setLineWidth(0.4);
  doc.line(14, signOffY, pageWidth - 14, signOffY);

  const colWidth = (pageWidth - 28) / 3;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(...POLYGON_PURPLE);

  // Signatory 1
  doc.text("PREPARED BY:", 14, signOffY + 6);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...TEXT_DARK);
  doc.text("Chief Mine Surveyor / Drone Team", 14, signOffY + 11);
  doc.text("Signature: ______________________", 14, signOffY + 26);
  doc.text(`Date: ${new Date().toLocaleDateString()}`, 14, signOffY + 32);

  // Signatory 2
  const sig2X = 14 + colWidth;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(...POLYGON_PURPLE);
  doc.text("VERIFIED BY:", sig2X, signOffY + 6);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...TEXT_DARK);
  doc.text("Colliery Manager / Mines Agent", sig2X, signOffY + 11);
  doc.text("Signature: ______________________", sig2X, signOffY + 26);
  doc.text(`Date: ${new Date().toLocaleDateString()}`, sig2X, signOffY + 32);

  // Signatory 3
  const sig3X = 14 + colWidth * 2;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(...POLYGON_PURPLE);
  doc.text("AUDITED / ACCEPTED BY:", sig3X, signOffY + 6);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...TEXT_DARK);
  doc.text("Regulatory / IBM Authority", sig3X, signOffY + 11);
  doc.text("Official Seal: ___________________", sig3X, signOffY + 26);
  doc.text(`Approval Date: _________________`, sig3X, signOffY + 32);

  // Page 2 Footer
  doc.setFontSize(7.5);
  doc.setTextColor(148, 163, 184);
  doc.text("Page 2 of 2 • Polygon Geospatial Mining Suite • Confidential Colliery Audit Document", pageWidth / 2, pageHeight - 6, { align: "center" });

  // 8. Trigger Download
  const safeProjectName = projectName.replace(/[^a-zA-Z0-9_-]/g, "_");
  const safeCurrent = currentSurvey.replace(/[^a-zA-Z0-9_-]/g, "_");
  const safePast = pastSurvey.replace(/[^a-zA-Z0-9_-]/g, "_");
  const fileName = `Mining_Volume_Audit_${safeProjectName}_${safeCurrent}_vs_${safePast}.pdf`;

  doc.save(fileName);
  return doc;
}

/**
 * Generates and downloads an executive single-zone volumetric audit certificate (PDF).
 * Custom-tailored for a specific detected Cut or Fill polygon zone with 1.0x/1.1x/1.2x swell scenarios.
 * @param {Object} zoneData - The zone data object.
 * @returns {jsPDF|null} The generated jsPDF instance, or null if `zoneData` is missing.
 */
export function generateSingleZonePDFReport(zoneData) {
  if (!zoneData) {
    console.error("No zone data provided for single-zone PDF report.");
    return null;
  }

  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4"
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  const projectName = state.activeProject?.name || state.activeProject?.displayName || "Chatti Bariatu Coal Mining Project";
  const currentSurvey = zoneData.currentSurvey || state.activeProject?.displayName || "November 2026";
  const pastSurvey = zoneData.pastSurvey || "Previous Survey";
  const reportDate = new Date().toLocaleString();

  // Polygon Brand Color Palette (RGB)
  const POLYGON_PURPLE = [94, 25, 234];    // #5e19ea
  const POLYGON_VIOLET = [124, 58, 237];   // #7c3aed
  const SLATE_900 = [15, 23, 42];          // #0f172a
  const SLATE_600 = [71, 85, 105];         // #475569
  const BORDER_PURPLE = [221, 214, 254];   // #ddd6fe
  const BG_LIGHT_PURPLE = [245, 243, 255]; // #f5f3ff
  const TEXT_DARK = [15, 23, 42];

  const isCut = zoneData.type === "cut";
  const zoneColor = isCut ? POLYGON_PURPLE : [220, 38, 38];
  const typeBadgeText = isCut ? "STOCKPILE / OVERBURDEN DUMP" : "PIT BENCH / VOID EXCAVATION";
  const netVolumeSign = isCut ? "+" : "-";

  // Swell Scenarios for this specific zone
  const vol100 = zoneData.volume * 1.0;
  const vol110 = zoneData.volume * 1.1;
  const vol120 = zoneData.volume * 1.2;

  // 1. Top Header Banner
  doc.setFillColor(...SLATE_900);
  doc.rect(0, 0, pageWidth, 36, "F");

  doc.setFillColor(...zoneColor);
  doc.rect(0, 36, pageWidth, 2.5, "F");

  // Title Text
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text("POLYGON GEOSPATIAL MINING AUDIT", pageWidth / 2, 16, { align: "center" });

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.setTextColor(203, 213, 225);
  doc.text("Individual Volumetric Zone Audit Certificate", pageWidth / 2, 23, { align: "center" });

  doc.setFontSize(8);
  doc.setTextColor(148, 163, 184);
  doc.text(`Official Mining Audit Document • Generated: ${reportDate}`, pageWidth / 2, 30, { align: "center" });

  // 2. Metadata Box
  autoTable(doc, {
    startY: 42,
    theme: "plain",
    styles: { fontSize: 8.5, cellPadding: 2, textColor: TEXT_DARK },
    body: [
      [
        { content: "Project / Colliery:", styles: { fontStyle: "bold", textColor: SLATE_600 } },
        { content: projectName, styles: { fontStyle: "bold", textColor: TEXT_DARK } },
        { content: "Zone Identifier:", styles: { fontStyle: "bold", textColor: SLATE_600 } },
        { content: zoneData.title, styles: { fontStyle: "bold", textColor: zoneColor } }
      ],
      [
        { content: "Present Survey (Target):", styles: { fontStyle: "bold", textColor: SLATE_600 } },
        { content: currentSurvey, styles: { fontStyle: "bold", textColor: POLYGON_PURPLE } },
        { content: "Previous Survey (Base):", styles: { fontStyle: "bold", textColor: SLATE_600 } },
        { content: pastSurvey, styles: { fontStyle: "bold", textColor: [234, 88, 12] } }
      ],
      [
        { content: "Zone Classification:", styles: { fontStyle: "bold", textColor: SLATE_600 } },
        { content: typeBadgeText, styles: { fontStyle: "bold", textColor: zoneColor } },
        { content: "Coordinate System:", styles: { fontStyle: "bold", textColor: SLATE_600 } },
        { content: "EPSG:3395 (World Mercator)" }
      ]
    ]
  });

  // 3. TABLE 1: Zone Volumetric & Spatial Characteristics
  const startYTable1 = doc.lastAutoTable.finalY + 6;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10.5);
  doc.setTextColor(...zoneColor);
  doc.text("ZONE VOLUMETRIC & SPATIAL CHARACTERISTICS", 14, startYTable1);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...SLATE_600);
  doc.text(`Independent measurement extracted from difference raster between ${pastSurvey} and ${currentSurvey}.`, 14, startYTable1 + 4);

  autoTable(doc, {
    startY: startYTable1 + 6,
    theme: "grid",
    headStyles: {
      fillColor: zoneColor,
      textColor: [255, 255, 255],
      fontStyle: "bold",
      fontSize: 8.5,
      cellPadding: 3
    },
    styles: {
      fontSize: 8,
      cellPadding: 3,
      textColor: TEXT_DARK,
      lineColor: BORDER_PURPLE,
      lineWidth: 0.2
    },
    head: [["Audit Metric", "Measured Value", "Engineering Interpretation"]],
    body: [
      [
        { content: isCut ? "Total Cut Volume (Stockpile / Dump)" : "Total Fill Volume (Pit Void)", styles: { fontStyle: "bold" } },
        { content: `${formatNum(zoneData.volume)} m³`, styles: { fontStyle: "bold", halign: "right", textColor: zoneColor } },
        isCut ? "Volume of material sitting above baseline to be cut to level even" : "Volume of excavated void below baseline to be filled to level even"
      ],
      [
        { content: "Net Topographic Balance", styles: { fontStyle: "bold" } },
        { content: `${netVolumeSign}${formatNum(zoneData.volume)} m³`, styles: { fontStyle: "bold", halign: "right", textColor: isCut ? [16, 185, 129] : [185, 28, 28] } },
        isCut ? "Net Material Dumped (+Volume Increased)" : "Net Material Excavated (-Volume Decreased)"
      ],
      [
        { content: "Surface Footprint Area", styles: { fontStyle: "bold" } },
        { content: `${formatNum(zoneData.area)} m²`, styles: { halign: "right" } },
        `Covers approximately ${(zoneData.area / 10000).toFixed(2)} hectares`
      ],
      [
        { content: isCut ? "Maximum Dump Height" : "Maximum Pit Depth", styles: { fontStyle: "bold" } },
        { content: `${zoneData.maxRelief.toFixed(2)} m`, styles: { halign: "right" } },
        isCut ? "Peak elevation increase above previous survey" : "Maximum vertical bench drop below previous survey"
      ],
      [
        { content: "Mean Elevation Difference", styles: { fontStyle: "bold" } },
        { content: `${zoneData.meanRelief.toFixed(2)} m`, styles: { halign: "right" } },
        "Average vertical displacement across entire footprint"
      ]
    ]
  });

  // 4. TABLE 2: Swell / Expansion Factors for this Zone
  const startYTable2 = doc.lastAutoTable.finalY + 7;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10.5);
  doc.setTextColor(...SLATE_900);
  doc.text("MATERIAL BULKING & EXPANSION FACTORS FOR THIS ZONE", 14, startYTable2);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...SLATE_600);
  doc.text("Accounting for in-situ bank volume versus loosened transport volume.", 14, startYTable2 + 4);

  autoTable(doc, {
    startY: startYTable2 + 6,
    theme: "grid",
    headStyles: {
      fillColor: SLATE_900,
      textColor: [255, 255, 255],
      fontStyle: "bold",
      fontSize: 8.5,
      cellPadding: 3
    },
    styles: {
      fontSize: 8,
      cellPadding: 3,
      textColor: TEXT_DARK,
      lineColor: BORDER_PURPLE,
      lineWidth: 0.2
    },
    head: [["Swell Condition", "Expansion Factor", "Calculated Volume (m³)", "Material Dispatched Interpretation"]],
    body: [
      [
        { content: "Normal (Solid In-Situ)", styles: { fontStyle: "bold" } },
        "1.00x",
        { content: `${formatNum(vol100)} m³`, styles: { fontStyle: "bold", halign: "right" } },
        "Bank cubic meters (solid compact ground)"
      ],
      [
        { content: "Moderate Swell (Coal & Shale)", styles: { fontStyle: "bold" } },
        "1.10x",
        { content: `${formatNum(vol110)} m³`, styles: { fontStyle: "bold", textColor: POLYGON_PURPLE, halign: "right" } },
        "10% loosened volume for ripped coal & fractured shale"
      ],
      [
        { content: "Standard Rock Swell (Blasted Rock)", styles: { fontStyle: "bold" } },
        "1.20x",
        { content: `${formatNum(vol120)} m³`, styles: { fontStyle: "bold", textColor: POLYGON_PURPLE, halign: "right" } },
        "20% rock bulking for blasted sandstone & dumped overburden"
      ]
    ]
  });

  // Callout Box
  const compY = doc.lastAutoTable.finalY + 4;
  doc.setFillColor(...BG_LIGHT_PURPLE);
  doc.setDrawColor(...zoneColor);
  doc.setLineWidth(0.3);
  doc.roundedRect(14, compY, pageWidth - 28, 13, 2, 2, "FD");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(...zoneColor);
  doc.text("ZONE AUDIT SUMMARY:", 18, compY + 4.5);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.8);
  doc.setTextColor(...TEXT_DARK);
  const summaryText = `For ${zoneData.title}, the measured in-situ volume is ${formatNum(vol100)} m³ across ${formatNum(zoneData.area)} m². At 1.10x bulking, volume is ${formatNum(vol110)} m³; at 1.20x rock swell, volume is ${formatNum(vol120)} m³.`;
  doc.text(summaryText, 18, compY + 9.5);

  // Official Sign-Off Block
  const signOffY = pageHeight - 48;
  doc.setDrawColor(...BORDER_PURPLE);
  doc.setLineWidth(0.4);
  doc.line(14, signOffY, pageWidth - 14, signOffY);

  const colWidth = (pageWidth - 28) / 3;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(...POLYGON_PURPLE);

  // Signatory 1
  doc.text("SURVEYOR / DRONE LEAD:", 14, signOffY + 5);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.setTextColor(...TEXT_DARK);
  doc.text("Chief Mine Surveyor", 14, signOffY + 10);
  doc.text("Signature: ___________________", 14, signOffY + 22);
  doc.text(`Date: ${new Date().toLocaleDateString()}`, 14, signOffY + 28);

  // Signatory 2
  const sig2X = 14 + colWidth;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(...POLYGON_PURPLE);
  doc.text("MINES MANAGER:", sig2X, signOffY + 5);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.setTextColor(...TEXT_DARK);
  doc.text("Colliery Manager / Agent", sig2X, signOffY + 10);
  doc.text("Signature: ___________________", sig2X, signOffY + 22);
  doc.text(`Date: ${new Date().toLocaleDateString()}`, sig2X, signOffY + 28);

  // Signatory 3
  const sig3X = 14 + colWidth * 2;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.setTextColor(...POLYGON_PURPLE);
  doc.text("AUDITED / ACCEPTED:", sig3X, signOffY + 5);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.setTextColor(...TEXT_DARK);
  doc.text("Regulatory / IBM Authority", sig3X, signOffY + 10);
  doc.text("Official Seal: ________________", sig3X, signOffY + 22);
  doc.text(`Approval Date: ______________`, sig3X, signOffY + 28);

  // Footer
  doc.setFontSize(7);
  doc.setTextColor(148, 163, 184);
  doc.text(`Polygon Geospatial Mining Suite • Zone Audit Certificate: ${zoneData.title}`, pageWidth / 2, pageHeight - 5, { align: "center" });

  const safeTitle = (zoneData.title || "Zone").replace(/[^a-zA-Z0-9_-]/g, "_");
  const fileName = `Zone_Audit_${safeTitle}_${Math.round(zoneData.volume)}m3.pdf`;
  doc.save(fileName);
  return doc;
}

/**
 * Generates and downloads a Master Multi-Zone Audit PDF covering all visible Cut & Fill zones.
 * Includes executive totals plus a complete sorted breakdown table.
 * @param {Array<Object>} zones - List of zone objects to include.
 * @returns {jsPDF|null} The generated jsPDF document instance.
 */
export function generateAllZonesSummaryPDFReport(zones) {
  if (!zones || zones.length === 0) {
    console.error("No zones provided for master PDF report.");
    return null;
  }

  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: "a4"
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const projectName = state.activeProject?.name || state.activeProject?.displayName || "Chatti Bariatu Coal Mining Project";
  const currentSurvey = zones[0]?.currentSurvey || state.activeProject?.displayName || "November 2026";
  const pastSurvey = zones[0]?.pastSurvey || "Previous Survey";
  const reportDate = new Date().toLocaleString();

  const POLYGON_PURPLE = [94, 25, 234];
  const SLATE_900 = [15, 23, 42];
  const SLATE_600 = [71, 85, 105];
  const TEXT_DARK = [15, 23, 42];

  const cutZones = zones.filter(z => z.type === "cut");
  const fillZones = zones.filter(z => z.type === "fill");
  const totalCutVol = cutZones.reduce((acc, z) => acc + (z.volume || 0), 0);
  const totalFillVol = fillZones.reduce((acc, z) => acc + (z.volume || 0), 0);
  const netVol = totalCutVol - totalFillVol;
  const totalArea = zones.reduce((acc, z) => acc + (z.area || 0), 0);

  // Header Banner
  doc.setFillColor(...SLATE_900);
  doc.rect(0, 0, pageWidth, 36, "F");
  doc.setFillColor(...POLYGON_PURPLE);
  doc.rect(0, 36, pageWidth, 2.5, "F");

  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.text("POLYGON MASTER MINING ZONES AUDIT", pageWidth / 2, 16, { align: "center" });

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.setTextColor(203, 213, 225);
  doc.text(`Consolidated Cut & Fill Spatial Inventory (${zones.length} Detected Zones)`, pageWidth / 2, 23, { align: "center" });

  doc.setFontSize(8);
  doc.setTextColor(148, 163, 184);
  doc.text(`Official Mining Audit Document • Generated: ${reportDate}`, pageWidth / 2, 30, { align: "center" });

  // Metadata Box
  autoTable(doc, {
    startY: 42,
    theme: "plain",
    styles: { fontSize: 8.5, cellPadding: 2, textColor: TEXT_DARK },
    body: [
      [
        { content: "Project / Colliery:", styles: { fontStyle: "bold", textColor: SLATE_600 } },
        { content: projectName, styles: { fontStyle: "bold", textColor: TEXT_DARK } },
        { content: "Detection Threshold:", styles: { fontStyle: "bold", textColor: SLATE_600 } },
        { content: `T = ${(state.ibmZoneThreshold || 1.5).toFixed(2)} m` }
      ],
      [
        { content: "Present Survey:", styles: { fontStyle: "bold", textColor: SLATE_600 } },
        { content: currentSurvey, styles: { fontStyle: "bold", textColor: POLYGON_PURPLE } },
        { content: "Previous Survey:", styles: { fontStyle: "bold", textColor: SLATE_600 } },
        { content: pastSurvey, styles: { fontStyle: "bold", textColor: [234, 88, 12] } }
      ]
    ]
  });

  // Executive KPI Summary Table
  autoTable(doc, {
    startY: doc.lastAutoTable.finalY + 5,
    head: [["Total Cut (Stockpiles/Dumps)", "Total Fill (Pit Voids)", "Net Balance (Cut - Fill)", "Total Affected Area"]],
    body: [[
      `+${formatNum(totalCutVol, 0)} m³ (${cutZones.length} zones)`,
      `-${formatNum(totalFillVol, 0)} m³ (${fillZones.length} zones)`,
      `${netVol >= 0 ? "+" : "-"}${formatNum(Math.abs(netVol), 0)} m³`,
      `${formatNum(totalArea, 0)} m²`
    ]],
    theme: "grid",
    headStyles: { fillColor: POLYGON_PURPLE, textColor: 255, fontSize: 8.5, halign: "center" },
    bodyStyles: { fontSize: 9, fontStyle: "bold", halign: "center", textColor: TEXT_DARK }
  });

  // Detailed Zone Breakdown Table
  const tableRows = zones.map((z, i) => {
    const isCut = z.type === "cut";
    return [
      String(i + 1),
      z.title || `${z.type.toUpperCase()} #${z.zoneIndex}`,
      isCut ? "CUT (Dump)" : "FILL (Void)",
      `${isCut ? "+" : "-"}${formatNum(z.volume, 0)}`,
      formatNum(z.area, 0),
      `${isCut ? "+" : "-"}${formatNum(z.maxRelief, 2)} m`,
      `${isCut ? "+" : "-"}${formatNum(z.meanRelief, 2)} m`
    ];
  });

  autoTable(doc, {
    startY: doc.lastAutoTable.finalY + 7,
    head: [["#", "Zone Name / Identifier", "Type", "Volume (m³)", "Area (m²)", "Max Relief", "Mean ΔZ"]],
    body: tableRows,
    theme: "striped",
    headStyles: { fillColor: SLATE_900, textColor: 255, fontSize: 8 },
    styles: { fontSize: 7.8, cellPadding: 2.2 },
    columnStyles: {
      0: { halign: "center", cellWidth: 10 },
      2: { halign: "center", cellWidth: 24 },
      3: { halign: "right", fontStyle: "bold" },
      4: { halign: "right" },
      5: { halign: "right" },
      6: { halign: "right" }
    }
  });

  // Footer
  doc.setFontSize(7);
  doc.setTextColor(148, 163, 184);
  doc.text(`Polygon Geospatial Mining Suite • Master Zones Audit (${zones.length} Zones)`, pageWidth / 2, pageHeight - 5, { align: "center" });

  const fileName = `Master_Mining_Zones_Audit_${zones.length}Zones.pdf`;
  doc.save(fileName);
  return doc;
}
