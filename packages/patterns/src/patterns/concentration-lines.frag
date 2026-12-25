// =============================================================================
//   concentration-lines — unified GPU pattern
//   Param Modulation epic pgen#2056, Batch 3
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
//                  palette smoothing in this pattern)
//
//   UNIFICATION NOTE: this shader replaces the former concentration-lines-pulse.frag.
//   The internal time math (globalPhase, u_speedInt) and per-line rand-derived
//   speedInteger are REMOVED. The host (use-gpu-canvas) runs resolveModulatedParams
//   before calling buildUniforms, so `u_pulsePhase` already holds the per-frame
//   resolved pulse displacement. The shader contains NO time math.
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS (inherited from former twin):
//
//     1. Per-line randomness: CPU pre-allocates line seeds from rand(); GPU
//        derives per-line random values from hash21(vec2(lineIndex, u_seed)).
//        Same statistical distribution, different specific values.
//
//     2. Sector density variation: CPU/GPU both use hash-derived sector boosts,
//        different placement per seed.
//
//     3. Per-line phase hash: CPU now uses hashString(i + "phase"); GPU uses
//        hash21(vec2(lineIndex, u_seed * seed_k)). Same approach.
//
//     4. Slider randomizeDefaults: CPU calls randomizeDefaults with
//        getStaticParamKeys(paramDefs); GPU reads static defaults via buildUniforms.

// Pattern-specific uniforms
uniform float u_lineCount;       // number of radial lines (maps to lineCount param)
uniform float u_innerRadius;     // inner exclusion radius in pixels (pre-computed JS-side)
uniform float u_outerRadius;     // outer extent in pixels (canvas diagonal, pre-computed)
uniform float u_lineWidthRange;  // outer half-width at max (pre-computed with granularity; pgen#2096 dropped global zoom)
// Already-modulated pulse displacement (resolveModulatedParams ran host-side).
// Neutral value 0 = no pulse → static output identical to pre-epic concentration-lines.
uniform float u_pulsePhase;      // pulse displacement in [-1, 1]
uniform vec2  u_center;          // focal point in pixel-space (cx, cy)
uniform float u_jitter;          // angular jitter in [0,1] — normalised jitter param
uniform float u_taperRatio;      // inner-to-outer taper ratio (default 0.1)

const float TWO_PI = 6.28318530717958647692;

void main() {
  // Pixel-space coordinate.
  vec2 fragCoord = patternFragCoord();

  // Polar coordinates relative to focal point.
  vec2 delta = fragCoord - u_center;
  float r = length(delta);

  // Angle in [0, 2π).
  float theta = atan(delta.y, delta.x);
  float thetaNorm = (theta + TWO_PI) * (1.0 / TWO_PI);
  thetaNorm = mod(thetaNorm, 1.0);

  // Bucket fragment into the nearest line by quantising the angle.
  float lineF = thetaNorm * u_lineCount;
  float lineIndex = floor(lineF);
  float angleFrac = lineF - lineIndex;

  // Per-line random values — see CPU/GPU PARITY DELTA #1 above.
  vec2 seed2 = vec2(lineIndex, u_seed * 137.5317);
  vec4 h = vec4(
    hash21(seed2),
    hash21(seed2 + vec2(17.3, 4.1)),
    hash21(seed2 + vec2(31.7, 9.3)),
    hash21(seed2 + vec2(53.1, 22.7))
  );

  // Angular jitter for this line.
  float jitterFactor = 1.0 + (h.x - 0.5) * u_jitter;
  float slitHalf = 0.35 * jitterFactor;

  // Sector density boost.
  float sectorCount = 4.0 + floor(hash21(vec2(u_seed * 99.1, 0.5)) * 5.0); // 4..8
  float sectorIdx = floor(mod(lineIndex / u_lineCount * sectorCount, sectorCount));
  float sectorBoost = 0.5 + hash21(vec2(sectorIdx, u_seed * 77.3)) * 1.5;
  float baseAlpha = min(1.0, (0.6 + h.w * 0.4) * sectorBoost);

  // Per-line phase (hash-derived, replaces the former rand()-driven perLinePhase).
  // Matches the CPU: hashString("concentrationLines,i,phase") → phase ∈ [0, 2π).
  float perLinePhase = hash21(seed2 + vec2(71.3, 43.1)) * TWO_PI;

  // Per-line outer-radius factor.
  float halfOuterFactor = 0.5 + h.z * 0.75;

  // Pulse displacement modulation.
  // CPU: pulse = pulsePhase * sin(perLinePhase)
  // GPU: same formula using hash-derived perLinePhase.
  float pulse = u_pulsePhase * sin(perLinePhase);

  // Length modulation: pulse ∈ [-pulsePhase, +pulsePhase] → lengthFactor near 1.
  float lengthFactor = 1.0 + pulse * 0.5;
  float drawnOuter = u_innerRadius + (u_outerRadius - u_innerRadius) * max(0.05, lengthFactor);

  // Alpha modulation.
  float alphaFactor = 1.0 + pulse * 0.5;
  float alpha = clamp(baseAlpha * alphaFactor, 0.0, 1.0);

  // Fragment tests: radial range + angular slit.
  bool inRadial = (r >= u_innerRadius) && (r <= drawnOuter);
  float angleDist = abs(angleFrac - 0.5);
  bool inSlit = angleDist < slitHalf;

  // Line taper width. u_taperRatio replaces the hardcoded 0.1 (default 0.1).
  float innerLineWidth = max(0.5, u_lineWidthRange * u_taperRatio);
  float outerLineWidthHalf = u_lineWidthRange * halfOuterFactor;
  float rFrac = clamp((r - u_innerRadius) / max(1.0, drawnOuter - u_innerRadius), 0.0, 1.0);
  float lineHalfPx = mix(innerLineWidth * 0.5, outerLineWidthHalf, rFrac);

  float perpPx = r * (angleDist * 2.0) * (TWO_PI / u_lineCount);
  bool inWidthTaper = perpPx < lineHalfPx;

  bool onLine = inRadial && inSlit && inWidthTaper;

  // Color: bg / fg (palette[0] / palette[1]).
  vec3 bg = paletteRGB(0);
  vec3 fg = paletteRGB(1);

  vec3 rgb = onLine ? mix(bg, fg, alpha) : bg;

  outColor = vec4(rgb, 1.0);
}
