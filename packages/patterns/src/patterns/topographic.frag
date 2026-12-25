// =============================================================================
//   topographic — GPU port of packages/patterns/src/patterns/topographic.ts
// =============================================================================
//
//   This file is the user-source half of the assembled fragment shader. The
//   shader loader (packages/sdk/src/glsl/assemble.ts) prepends the
//   standard lib chunks (precision, uniforms, hash, noise2d, fbm, palette)
//   so this file MUST NOT redeclare them — it just references the names.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_timeSec, u_seed, u_modActive, u_palette[24], v_uv, outColor
//
//   Pattern-specific uniforms below — bound JS-side by buildUniforms() in
//   topographic.ts. See lib/uniforms.glsl + UNIFORMS.md for the contract.
//
//   PARAM MODULATION UNIFICATION (pgen#2054 batch 1)
//
//     This shader was unified from the former animated twin `topographic-drift`.
//     The bespoke time math (`circularTimeOffset(timeSec, DURATION_SEC,
//     timeRadius)` injected into the fbm sample, plus `u_timeRadius` /
//     internal `u_timeSec`-driven drift) has been DELETED. Motion now comes
//     entirely from two modulatable offset params — `contourOffsetX` /
//     `contourOffsetY` — which the host resolves PER FRAME and passes here as
//     `u_contourOffsetX` / `u_contourOffsetY`. The shader simply adds those
//     (already-modulated) offsets to the fbm sample coords. A default
//     modulation preset (see topographic.ts `defaultModulations`) drives those
//     two offsets with a quadrature LFO-sine pair, reproducing the old drift.
//
//   CPU/GPU PARITY (pgen#4742):
//
//     The host passes seed-resolved params plus a deterministic noise origin.
//     The local fBm mirrors sampleTopographicParityFbm() in topographic.ts and
//     uses valueNoise(), whose hash21 lattice has an audited float32 CPU twin.
//     Contours use the CPU's exact current/right/down level-crossing rule rather
//     than derivative AA. This keeps the terrain topology and every cyclic
//     palette family aligned without requiring pixel identity at raster edges.

uniform float u_noiseScale;       // CPU noiseScale (granularity control, pgen#2098)
uniform float u_baseNoiseScale;   // noiseScale slider defaultValue — anchors the granularity zoom about the canvas center (Granularity Root Point)
uniform float u_contourLevels;    // CPU contourLevels (passed as float for the divide)
uniform float u_octaves;          // CPU octaves — passed as float, truncated to int at fbm() call
uniform float u_contourOffsetX;   // Contour sample X offset in noise space (already modulated host-side)
uniform float u_contourOffsetY;   // Contour sample Y offset in noise space (already modulated host-side)
uniform float u_colorRotation;    // Palette rotation offset — mirrors CPU colorRotation param (pgen#2461)
uniform float u_fbmGain;          // fbm persistence/gain — mirrors CPU fbmGain param (pgen#2461)
uniform vec2 u_noiseOffset;        // deterministic field origin resolved from host-visible params

// CPU mirror: 7 foreground colours (palette indices 1..7).
const int FG_COUNT = 7;
const int MAX_OCTAVES = 8;

// Float-order twin of sampleTopographicParityFbm() in topographic.ts.
float topographicFbm(vec2 p, int octaves) {
  float sum = 0.0;
  float normalizer = 0.0;
  float amplitude = 1.0;
  float frequency = 1.0;
  for (int i = 0; i < MAX_OCTAVES; i++) {
    if (i >= octaves) break;
    sum += amplitude * valueNoise(p * frequency);
    normalizer += amplitude;
    frequency *= 2.0;
    amplitude *= u_fbmGain;
  }
  float signedHeight = (sum / normalizer) * 2.0 - 1.0;
  return clamp(signedHeight * 2.0, -1.0, 1.0);
}

int contourLevel(vec2 sampleP, int octaves) {
  float val = topographicFbm(sampleP, octaves);
  return int(floor((val + 1.0) * u_contourLevels * 0.5));
}

void main() {
  // Pixel-space coordinate. patternFragCoord() (lib/transform.glsl)
  // applies the inverse pattern-param transform. Identity-uniform value
  // is exactly `v_uv * u_resolution`. (Topic 3.5 / pgen#1227.)
  vec2 fragCoord = patternFragCoord();

  // ── Granularity Root Point — scale about the canvas CENTER ──────────────────
  // noiseScale (granularity) folds into the sample scale. Recenter fragCoord by
  // the canvas center before the scale, then add back c * u_baseNoiseScale so the
  // center pixel stays fixed as granularity grows the field. The recenter term is
  // (noiseScale − u_baseNoiseScale)-shaped — it vanishes when noiseScale equals
  // its default. Mirrors the CPU twin float-for-float. Field origin added after.
  vec2 c = u_resolution * 0.5;
  vec2 sampleP = (fragCoord - c) * u_noiseScale
    + c * u_baseNoiseScale
    + u_noiseOffset;

  // Contour offset — drives the sample point. Motion (when any) comes from the
  // host modulating u_contourOffsetX/Y per frame; with the default preset that
  // pair traces a circle, reproducing the old drift. With no modulation both
  // are 0 (static terrain — no host-driven drift).
  vec2 off = vec2(u_contourOffsetX, u_contourOffsetY);

  sampleP += off;
  int octaves = clamp(int(u_octaves), 1, MAX_OCTAVES);
  int levelInt = contourLevel(sampleP, octaves);
  int levelRight = contourLevel(sampleP + vec2(u_noiseScale, 0.0), octaves);
  int levelDown = contourLevel(sampleP + vec2(0.0, u_noiseScale), octaves);
  float line = (levelInt != levelRight || levelInt != levelDown) ? 1.0 : 0.0;

  // Pick the contour color from the floored level, rotated by u_colorRotation (pgen#2461).
  // u_colorRotation mirrors the CPU colorRotation param (seedRandomized select, 0..6).
  int rotOffset = int(u_colorRotation);
  int colorIndex = (((levelInt + rotOffset) % FG_COUNT) + FG_COUNT) % FG_COUNT;

  vec3 bg = paletteRGB(0);
  // Contour colors live in palette[1..7].
  vec3 fg = paletteRGB(colorIndex + 1);

  // Mix bg → fg by the AA line mask.
  vec3 rgb = mix(bg, fg, line);

  outColor = vec4(rgb, 1.0);
}
