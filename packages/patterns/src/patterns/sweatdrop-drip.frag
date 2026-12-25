// =============================================================================
//   sweatdrop-drip — anime sweat drops dripping / pulsing (emanata accent)
//   Fukidashi family, animated batch #10 / pgen#3236 (epic pgen#3226)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash,
//   noise2d, fbm, palette, helpers2) — DO NOT redeclare. `transform` provides
//   patternFragCoord(); `hash` provides hash21()/hash22().
//
//   Standard uniforms consumed: u_resolution, u_seed, u_palette[24], v_uv,
//   outColor, u_modActive (0.0/1.0). u_timeSec is available but MUST NOT be used
//   for motion.
//
//   NO TIME MATH IN THIS SHADER. Motion comes from host-resolved u_dripPhase.
//
//   VISUAL:
//     A lattice of cells, each hosting one teardrop glyph that slides downward
//     (drips) on its own phase and pulses in size as it falls. Seed-INDEPENDENT
//     on BOTH paths so the CPU static output byte-matches this u_modActive==0.0
//     branch.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). Both use
//     the same lattice, teardrop metric, drip/pulse formula, and hard floor()
//     step bucketing — no mix() smoothing in the static branch.

// Drop lattice density (granularity folded JS-side: scale * granularity).
uniform float u_dropScale;

// Pre-granularity scale — anchors the granularity zoom about the canvas center.
uniform float u_baseDropScale;

// Drop radius as a fraction of cell size.
uniform float u_dropSize;

// Already-modulated drip phase in radians (host-resolved). Neutral = 0.
uniform float u_dripPhase;

const float SD_TWO_PI = 6.28318530717958647692;

// Teardrop coverage at local offset (dx,dy) for radius r.
float teardropGlyph(float dx, float dy, float r) {
  float taperRaw = 1.0 + min(dy, 0.0) * 2.2;
  float taper = max(taperRaw, 0.05);
  float widthScaled = dx / taper;
  float d = sqrt(widthScaled * widthScaled + dy * dy);
  float cov = 1.0 - d / r;
  return max(cov, 0.0);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  // Granularity Root Point — scale about the canvas CENTER. Mirrors
  // centeredCoord() float-for-float (identity-at-1).
  vec2 c = (0.5 * u_resolution) / minDim;
  vec2 wp = (uv - c) * u_dropScale + c * u_baseDropScale;

  vec2 cellId = floor(wp);
  vec2 f = wp - cellId;

  vec2 j = hash22(cellId);
  float cellHash = hash21(cellId);

  // Horizontal center jittered; vertical center DRIPS down on phase.
  float cx = 0.2 + j.x * 0.6;
  float fallRaw = u_dripPhase / SD_TWO_PI + cellHash;
  float fall = fallRaw - floor(fallRaw);  // fract
  float cy = 0.15 + fall * 0.7;

  // Size pulse as it falls.
  float pulse = 0.85 + 0.15 * sin(fall * SD_TWO_PI);
  float rEff = u_dropSize * pulse;

  float dx = f.x - cx;
  float dy = f.y - cy;
  float cov = teardropGlyph(dx, dy, rEff);

  int brightIdx = int(cellHash * 7.0) + 1;
  brightIdx = clamp(brightIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 bright = paletteRGB(brightIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard floor() step bucketing, must match CPU generate().
    float steps = 4.0;
    float litLevel = floor(cov * steps) / steps;
    rgb = mix(base, bright, litLevel);
  } else {
    // Animated branch — smooth coverage for a soft glossy drop.
    float litLevel = cov;
    rgb = mix(base, bright, litLevel);
  }

  outColor = vec4(rgb, 1.0);
}
