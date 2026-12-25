// =============================================================================
//   flash-ring-pulse — flash / explosion rings pulsing outward (emanata burst)
//   Fukidashi family, animated batch #10 / pgen#3236 (epic pgen#3226)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash,
//   noise2d, fbm, palette, helpers2) — DO NOT redeclare. `transform` provides
//   patternFragCoord(); `hash` provides hash21().
//
//   Standard uniforms consumed: u_resolution, u_seed, u_palette[24], v_uv,
//   outColor, u_modActive (0.0/1.0). u_timeSec is available but MUST NOT be used
//   for motion.
//
//   NO TIME MATH IN THIS SHADER. Motion comes from host-resolved u_ringPhase.
//
//   VISUAL:
//     A lattice of small ring emitters, each firing a thin concentric ring that
//     expands outward and fades on its own phase. Deliberately NOT a single
//     full-canvas radial impact (cf. beta-flash / screen-flash-burst).
//     Seed-INDEPENDENT on BOTH paths so the CPU static output byte-matches this
//     u_modActive==0.0 branch.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). Both use
//     the same lattice, ring-band metric, expand/fade formula, and hard floor()
//     step bucketing — no mix() smoothing in the static branch.

// Emitter lattice density (granularity folded JS-side: scale * granularity).
uniform float u_ringScale;

// Pre-granularity scale — anchors the granularity zoom about the canvas center.
uniform float u_baseRingScale;

// Ring stroke thickness (fraction of cell).
uniform float u_ringThickness;

// Already-modulated ring phase in radians (host-resolved). Neutral = 0.
uniform float u_ringPhase;

const float FR_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  // Granularity Root Point — scale about the canvas CENTER. Mirrors
  // centeredCoord() float-for-float (identity-at-1).
  vec2 c = (0.5 * u_resolution) / minDim;
  vec2 wp = (uv - c) * u_ringScale + c * u_baseRingScale;

  vec2 cellId = floor(wp);
  vec2 fc = wp - cellId;
  // Offset from the cell CENTER (0.5,0.5).
  float lx = fc.x - 0.5;
  float ly = fc.y - 0.5;
  float rad = sqrt(lx * lx + ly * ly);

  float cellHash = hash21(cellId);

  // Expanding ring: progress p ∈ [0,1), per-emitter phase offset.
  float pRaw = u_ringPhase / FR_TWO_PI + cellHash;
  float p = pRaw - floor(pRaw);  // fract
  float maxRadius = 0.45;
  float ringR = p * maxRadius;

  float distToRing = abs(rad - ringR);
  float covRaw = 1.0 - distToRing / u_ringThickness;
  float fade = 1.0 - p;
  float cov = max(covRaw, 0.0) * fade;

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
    // Animated branch — smooth ring band for a glowing pulse.
    float litLevel = cov;
    rgb = mix(base, bright, litLevel);
  }

  outColor = vec4(rgb, 1.0);
}
