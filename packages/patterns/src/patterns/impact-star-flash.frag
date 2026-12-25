// =============================================================================
//   impact-star-flash — outlined impact stars flashing in scale (emanata burst)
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
//   NO TIME MATH IN THIS SHADER. Motion comes from host-resolved u_flashPhase.
//
//   VISUAL:
//     A lattice of cells, each hosting an outlined N-pointed impact star that
//     scale-flashes on its own phase. Seed-INDEPENDENT on BOTH paths so the CPU
//     static output byte-matches this u_modActive==0.0 branch.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). Both use
//     the same lattice, polar star metric, flash formula, and hard floor() step
//     bucketing — no mix() smoothing in the static branch.

// Star lattice density (granularity folded JS-side: scale * granularity).
uniform float u_starScale;

// Pre-granularity scale — anchors the granularity zoom about the canvas center.
uniform float u_baseStarScale;

// Number of star points (spikes).
uniform float u_points;

// Outline thickness as a fraction of star radius.
uniform float u_outline;

// Already-modulated flash phase in radians (host-resolved). Neutral = 0.
uniform float u_flashPhase;

const float IS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  // Granularity Root Point — scale about the canvas CENTER. Mirrors
  // centeredCoord() float-for-float (identity-at-1).
  vec2 c = (0.5 * u_resolution) / minDim;
  vec2 wp = (uv - c) * u_starScale + c * u_baseStarScale;

  vec2 cellId = floor(wp);
  vec2 fc = wp - cellId;
  // Local offset from the cell CENTER (0.5,0.5).
  float lx = fc.x - 0.5;
  float ly = fc.y - 0.5;

  vec2 j = hash22(cellId);
  float cellHash = hash21(cellId);

  float baseRadius = 0.3;
  float flashArg = u_flashPhase + cellHash * IS_TWO_PI;
  float flash = 0.8 + 0.2 * sin(flashArg);
  float rStar = baseRadius * flash;

  float ang = atan(ly, lx);
  float rad = sqrt(lx * lx + ly * ly);
  float rot = j.x * IS_TWO_PI;
  float spikes = 0.65 + 0.35 * cos(u_points * (ang + rot));
  float edge = rStar * spikes;

  float band = u_outline * rStar;
  float distToEdge = abs(rad - edge);
  float covRaw = 1.0 - distToEdge / band;
  float inside = (rad < edge + band) ? 1.0 : 0.0;
  float cov = max(covRaw, 0.0) * inside;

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
    // Animated branch — smooth outline glow for a flashing burst.
    float litLevel = cov;
    rgb = mix(base, bright, litLevel);
  }

  outColor = vec4(rgb, 1.0);
}
