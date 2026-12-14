// src/ui/viewport.js
// Viewport offset calculations, responsive sidebar flyout interactions

import { state } from "../core/state.js";
import { clearAllLeftPanelState } from "../services/clearState.js";

/**
 * Calculates the width in screen pixels occupied by the left sidebar and flyout.
 * Ensures 3D camera targeting centers the terrain in the visible canvas area.
 * @returns {number} Horizontal offset in pixels (378 when flyout is open, 58 when collapsed).
 */
export function getVisibleViewportOffset() {
  const leftPanel = document.getElementById("flyoutPanel");
  const isLeftPanelOpen = leftPanel && !leftPanel.classList.contains("closed");
  // 58px icon sidebar + (320px flyout panel if open)
  const leftPx = isLeftPanelOpen ? 378 : 58;
  return leftPx;
}

/**
 * Collapses the left flyout panel and clears active styling from sidebar icon buttons.
 */
export function closeFlyout() {
  const flyoutPanel = document.getElementById('flyoutPanel');
  const iconBtns = document.querySelectorAll('.left-icon-btn');
  if (flyoutPanel) flyoutPanel.classList.add('closed');
  iconBtns.forEach(b => b.classList.remove('active'));
}

/**
 * Initializes left sidebar flyout switching, brand logo reload, and feature-section accordions.
 * Resets transient left-panel tool state on tab switch while keeping clipped ROIs and right-panel overlays.
 */
export function initViewportUI() {
  const flyoutPanel = document.getElementById('flyoutPanel');
  const toggleFlyoutPanel = document.getElementById('toggleFlyoutPanel');
  const iconBtns = document.querySelectorAll('.left-icon-btn');
  const flyoutGroups = document.querySelectorAll('.left-group');
  const flyoutTitle = document.getElementById('flyoutTitle');
  const btnBrandLogo = document.getElementById('btnBrandLogo');

  btnBrandLogo?.addEventListener('click', () => {
    window.location.reload();
  });

  // Open / Switch Flyout
  iconBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-target');
      if (!targetId || !flyoutPanel) return;

      const isAlreadyActiveAndOpen = btn.classList.contains('active') && !flyoutPanel.classList.contains('closed');

      // If clicking the currently active button while open, toggle it closed
      if (isAlreadyActiveAndOpen) {
        closeFlyout();
        return;
      }

      // Otherwise, open it and switch active state
      flyoutPanel.classList.remove('closed');

      // Update buttons
      iconBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      // Update groups visibility
      flyoutGroups.forEach(g => {
        if (g.id === targetId) {
          g.classList.remove('hidden');
          g.classList.add('active');
          g.style.display = 'block';
        } else {
          g.classList.add('hidden');
          g.classList.remove('active');
          g.style.display = 'none';
        }
      });

      // Update Title
      if (flyoutTitle) {
        flyoutTitle.textContent = btn.getAttribute('title') || 'Panel';
      }

      // Reset left panel active drawing/measure state (preserves active clipped ROI & right panel overlays)
      clearAllLeftPanelState(true);
    });
  });

  // Close button inside flyout
  toggleFlyoutPanel?.addEventListener('click', () => {
    closeFlyout();
  });

  // Left Panel Features Accordions
  document.querySelectorAll("#panel-features .ws-card-header").forEach(header => {
    const disclosure = header.querySelector(".ws-expand-icon");
    const list = document.getElementById(disclosure.getAttribute("aria-controls"));
    header.addEventListener("click", e => {
      if ((e.target.closest("button") && !disclosure.contains(e.target)) || e.target.closest("label, input")) return;
      const expanding = list.hidden;
      list.hidden = !expanding;
      disclosure.setAttribute("aria-expanded", String(expanding));

      if (expanding) {
        if (header.id === "featuresLinesHeader") {
          const volumeSvg = document.getElementById("volumeSvg");
          if (volumeSvg) volumeSvg.style.display = "none";
          state.multiSelectedVolumesMap?.clear();
          if (typeof window.updateMultiOverlaySvg === "function") window.updateMultiOverlaySvg();
        } else if (header.id === "featuresPolygonsHeader") {
          const measureSvg = document.getElementById("measureSvg");
          if (measureSvg) measureSvg.style.display = "none";
          state.multiSelectedReportsMap?.clear();
          if (typeof window.updateMultiOverlaySvg === "function") window.updateMultiOverlaySvg();
        }
      }
    });
  });
}
