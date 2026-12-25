// =============================================================================
//   tube-braid — three-strand braid rope of round 3D tubes (animated)
//   GLSL Animated Patterns epic pgen#2637, batch 36 sub pgen#2645
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord();
//   `helpers2` provides rot2().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_flowPhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output matches CPU generate(): same three
//     sinusoidal strands, same depth-based over/under (cos of phase), same round
//     shade and highlight formula at flowPhase. The animated branch adds a
//     glossier moving highlight via mix().
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   tube-braid.ts). Uniform list MUST match buildUniforms().

// Number of braid bands across the short edge = BASE_BANDS * granularity.
uniform float u_bands;

// Pre-granularity band count (u_bands BEFORE * granularity). Used ONLY to anchor
// the granularity zoom about the canvas center — see the "Granularity Root
// Point" block in main(). At granularity=1, u_bands == u_baseBands and the
// recenter term vanishes (identity-at-1, byte-matches CPU generate()).
uniform float u_baseBands;

// Tube radius as a fraction of band half-height (TUBE_RADIUS_FRAC * tubeRadius).
uniform float u_tubeRadius;

// Already-modulated flow phase in radians. Neutral = 0 → static. NO time math.
uniform float u_flowPhase;

// Structural sliders (seedRandomize:false, not modulatable). Threaded
// identically to generate(): strand swing amplitude and braid wavelength.
// Defaults (0.6 / 1.0) reproduce the old SWING / BRAID_WAVELEN constants.
uniform float u_swing;
uniform float u_braidWavelen;

const float TB_TWO_PI = 6.28318530717958647692;
const float TB_STRAND_PHASE = 2.09439510239319549231; // 2π/3

void main() {
  vec2 fragCoord = patternFragCoord();

  // ── Granularity Root Point — scale about the canvas CENTER ──────────────────
  // Granularity folds into u_bands. Working in band-spacing units, the naive
  // `pos = fragCoord / (minDim/u_bands)` pins pos=0 to the top-left corner, so
  // growing granularity zooms the braid out of the corner. Anchor the scale
  // about the canvas center: recenter uv by c, scale by u_bands, then add back
  // c * u_baseBands. The recenter term is (granularity−1)-shaped — at
  // granularity=1, u_bands == u_baseBands and pos == uv * u_bands exactly
  // (identity-at-1, byte-matches CPU generate()). MUST mirror centeredCoord() in
  // generators/_setup.ts float-for-float so the u_modActive==0.0 static branch
  // byte-matches the CPU twin. pos.y indexes the band; pos.x drives gxw.
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;
  vec2 c = (0.5 * u_resolution) / minDim;          // canvas-center in uv space
  vec2 pos = (uv - c) * u_bands + c * u_baseBands;

  float bandIdx = floor(pos.y);
  float ly = (pos.y - (bandIdx + 0.5)) * 2.0; // [-1, 1]
  float gxw = (pos.x / u_braidWavelen) * TB_TWO_PI;

  float bestDepth = -2.0;
  float bestShade = 0.0;
  int bestStrand = -1;
  for (int k = 0; k < 3; k++) {
    float ph = gxw + float(k) * TB_STRAND_PHASE;
    float yc = u_swing * sin(ph);
    float depth = cos(ph);
    float d = abs(ly - yc);
    float t = d / u_tubeRadius;
    if (t < 1.0) {
      float shade = sqrt(1.0 - t * t);
      if (depth > bestDepth) {
        bestDepth = depth;
        bestShade = shade;
        bestStrand = k;
      }
    }
  }

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (bestStrand >= 0) {
    int ci = 1 + int(mod(bandIdx * 3.0 + float(bestStrand), 7.0));
    ci = clamp(ci, 1, PALETTE_SIZE - 1);
    vec3 base = paletteRGB(ci);

    float depthLight = 0.5 + 0.5 * bestDepth;
    float hi = 0.5 + 0.5 * cos(gxw - u_flowPhase);
    float lit = bestShade * (0.4 + 0.35 * depthLight + 0.25 * hi);

    if (u_modActive == 0.0) {
      // Static branch — matches CPU generate() exactly.
      rgb = base * lit;
    } else {
      // Animated branch — glossier moving highlight.
      rgb = mix(base * lit, vec3(1.0), bestShade * hi * 0.35);
    }
  }

  outColor = vec4(rgb, 1.0);
}
