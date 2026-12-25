// =============================================================================
//   pulsing-dot-grid — unified GPU pattern (Param Modulation epic pgen#2056 Batch 3)
// =============================================================================
//
//   This file is the user-source half of the assembled fragment shader. The
//   shader loader (packages/sdk/src/glsl/assemble.ts) prepends the
//   standard lib chunks (precision, uniforms, hash, noise2d, fbm, palette)
//   so this file MUST NOT redeclare them — it just references the names.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_timeSec, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — set by hasActiveModulation; NOT used for
//                  palette smoothing in this pattern since bg/dot blend is
//                  continuous, not bucketed)
//
//   UNIFICATION NOTE: the former `u_pulseAmp` + time math are REMOVED.
//   The host (use-gpu-canvas) runs resolveModulatedParams before calling
//   buildUniforms, so `u_pulsePhase` already holds the per-frame resolved
//   pulse displacement. The shader contains NO time math.
//
//   Unified render formula:
//     radius = baseR * (1 + u_pulsePhase * sin(cellPhase))
//   At u_pulsePhase=0 → radius = baseR (static, all dots same size).
//   When modulated, u_pulsePhase swings ±pulseAmp; per-cell sin(cellPhase)
//   staggers the timing so dots breathe independently.
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//
//     1. Hash function: GPU uses `hash21(cell + seedOffset)` (iqint1, see
//        lib/hash.glsl). CPU uses `hashString("x,y,suffix")` (mulberry32-ish).
//        Both are deterministic per-cell, but pick different specific phases /
//        colors per cell for the same seed. Same precedent as marble-drift
//        DELTA #3 — same visual breathing field, different cell details.
//
//     2. Slider defaults: CPU `generate()` reads slider defaults via
//        `getParam` after `randomizeDefaults` with getStaticParamKeys(paramDefs);
//        GPU `buildUniforms()` substitutes hash-derived values for *untouched*
//        sliders (gridDensity / baseR) so the GPU path doesn't collapse to a
//        single static look across all seeds. Same workaround as the pre-epic
//        pattern.

uniform float u_gridDensity;   // cells across the canvas (10..28)
uniform float u_baseR;         // dot radius in cell-fraction units (0.15..0.35)
// Already-modulated pulse displacement (resolveModulatedParams ran host-side).
// Neutral value 0 → radius = baseR → static dots (byte-stable static gate).
uniform float u_pulsePhase;    // pulse displacement in [-1, 1]

const float TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  // Normalize to 0..1 over the canvas — gridDensity is in cells-per-canvas.
  vec2 uv = fragCoord / u_resolution;
  vec2 scaled = uv * u_gridDensity;
  vec2 cell = floor(scaled);
  // Per-cell hashes: phase + palette index. u_seed shifts the cell space
  // so different seeds land on different phase/color layouts.
  vec2 seedOffset = vec2(u_seed * 137.5, u_seed * 91.7);
  float cellPhaseRaw = hash21(cell + seedOffset) * TWO_PI;
  float colorH = hash21(cell + seedOffset + vec2(31.0, 17.0));
  int colorIdx = int(colorH * 7.0) + 1; // palette[1..7]

  // Unified formula: radius = baseR * (1 + u_pulsePhase * sin(cellPhase))
  // At u_pulsePhase=0: radius = baseR (static). Per-cell sin(cellPhase)
  // staggers individual dot breathing.
  float radius = u_baseR * (1.0 + u_pulsePhase * sin(cellPhaseRaw));

  // Isotropic dot: compute pixel-space offset from cell centre and normalise
  // BOTH axes by the same scalar (cellSizeMin = shorter cell dimension in px).
  // Bug fix pgen#1362 / fix pgen#1371.
  vec2 cellSizePx = u_resolution / u_gridDensity;
  float cellSizeMin = min(cellSizePx.x, cellSizePx.y);
  vec2 cellCentrePx = (cell + 0.5) * cellSizePx;
  vec2 offsetPx = fragCoord - cellCentrePx;
  float dist = length(offsetPx) / max(cellSizeMin, 1.0);
  // 1.5 px AA in cell-fraction units of the shorter cell dimension.
  float aa = 1.5 / max(cellSizeMin, 1.0);
  float alpha = 1.0 - smoothstep(radius - aa, radius + aa, dist);
  vec3 bg = paletteRGB(0);
  vec3 dotColor = paletteRGB(colorIdx);
  outColor = vec4(mix(bg, dotColor, alpha), 1.0);
}
