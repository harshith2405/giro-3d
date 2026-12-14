// src/core/engine.js
// Giro3D 3D Instance Initialization and Custom Terrain Shader Patches

import Instance from "@giro3d/giro3d/core/Instance.js";
import LayeredMaterial from "@giro3d/giro3d/renderer/LayeredMaterial.js";
import { Color } from "three";
import { giroCrs } from "../config/crs.js";
import { state } from "./state.js";

// ---------------------------------------------------------------------------
// Patch Giro3D terrain shader to cleanly discard white / off-white padding border on drone orthophotos
// (disabled per-project via clipWhiteBorder: false, e.g. Satellite Photogrammetry with white buildings)
// ---------------------------------------------------------------------------
const origOnBeforeCompile = LayeredMaterial.prototype.onBeforeCompile;
/**
 * Inject fragment discard for near-white (> 0.96) orthophoto padding unless `clipWhiteBorder` is `false`.
 * @param {object} parameters - Three.js shader parameters object passed during material compilation.
 */
LayeredMaterial.prototype.onBeforeCompile = function(parameters) {
  if (origOnBeforeCompile) origOnBeforeCompile.call(this, parameters);
  const shouldClipWhite = state.activeProject?.clipWhiteBorder !== false;
  if (shouldClipWhite && parameters.fragmentShader && parameters.fragmentShader.includes("gl_FragColor.a *= maskOpacity;")) {
    parameters.fragmentShader = parameters.fragmentShader.replace(
      "gl_FragColor.a *= maskOpacity;",
      "gl_FragColor.a *= maskOpacity;\n    if (gl_FragColor.r > 0.96 && gl_FragColor.g > 0.96 && gl_FragColor.b > 0.96) { discard; }"
    );
  }
};

const origCacheKey = LayeredMaterial.prototype.customProgramCacheKey;
/**
 * Append white-border clipping mode to the WebGL shader cache key to prevent stale shader reuse across projects.
 * @returns {string} Program cache key incorporating the active clipping flag.
 */
LayeredMaterial.prototype.customProgramCacheKey = function() {
  const base = origCacheKey ? origCacheKey.call(this) : (this.defines.VISIBLE_COLOR_LAYER_COUNT ?? 0).toString();
  const shouldClipWhite = state.activeProject?.clipWhiteBorder !== false;
  return base + (shouldClipWhite ? "_clip_white" : "_no_clip");
};

// ---------------------------------------------------------------------------
// Giro3D instance initialization
// ---------------------------------------------------------------------------
/**
 * Create and configure the Giro3D `Instance` bound to `#view` with local clipping enabled.
 * @returns {Instance} The initialized Giro3D instance stored on `state.instance`.
 */
export function initEngine() {
  const instance = new Instance({
    target: "view",
    crs: giroCrs,
    backgroundColor: 0x000000,
  });

  if (instance.scene) {
    instance.scene.background = new Color(0x000000);
  }
  if (instance.renderer) {
    instance.renderer.setClearColor(0x000000, 1);
    instance.renderer.localClippingEnabled = true;
  }

  state.instance = instance;
  return instance;
}
