// =============================================================================
//   tube-knot — interlaced Celtic-knot lattice of round 3D tubes (animated)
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
//     When u_modActive == 0.0 the GPU output matches CPU generate(): same two
//     diagonal distance fields, same checkerboard over/under, same round shade
//     and highlight formula at flowPhase. The animated branch adds a glossier
//     moving highlight via mix().
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   tube-knot.ts). Uniform list MUST match buildUniforms().

// Number of diagonal spacings across the short edge = BASE_DIAG * granularity.
uniform float u_diag;

// Pre-granularity diagonal density (u_diag BEFORE * granularity). Used ONLY to
// anchor the granularity zoom about the canvas center — see the "Granularity
// Root Point" block in main(). At granularity=1, u_diag == u_baseDiag and the
// recenter term vanishes (identity-at-1, byte-matches CPU generate()).
uniform float u_baseDiag;

// Tube radius as a fraction of diagonal spacing (TUBE_RADIUS_FRAC * tubeRadius).
uniform float u_tubeRadius;

// Already-modulated flow phase in radians. Neutral = 0 → static. NO time math.
uniform float u_flowPhase;

// Highlight angular frequency (FLOW_FREQ). Structural slider, default 1.4.
uniform float u_flowFreq;

const float TK_SQRT1_2 = 0.70710678118654752440; // 1/√2

void main() {
  vec2 fragCoord = patternFragCoord();

  // ── Granularity Root Point — scale about the canvas CENTER ──────────────────
  // Granularity folds into u_diag. Naively `grid = fragCoord / (minDim/u_diag)`
  // pins grid=0 to the top-left corner, so growing granularity zooms the lattice
  // out of the corner. Anchor the scale about the canvas center: recenter uv by
  // c, scale by u_diag, then add back c * u_baseDiag. The recenter term is
  // (granularity−1)-shaped — at granularity=1, u_diag == u_baseDiag and
  // grid == uv * u_diag exactly (identity-at-1, byte-matches CPU generate()).
  // MUST mirror centeredCoord() in generators/_setup.ts float-for-float so the
  // u_modActive==0.0 static branch byte-matches the CPU twin.
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;
  vec2 c = (0.5 * u_resolution) / minDim;          // canvas-center in uv space
  vec2 grid = (uv - c) * u_diag + c * u_baseDiag;

  float u = (grid.x + grid.y) * TK_SQRT1_2; // slope(-1) family axis
  float v = (grid.x - grid.y) * TK_SQRT1_2; // slope(+1) family axis

  float lineU = floor(u + 0.5);
  float dU = abs(u - lineU);
  float lineV = floor(v + 0.5);
  float dV = abs(v - lineV);

  bool inU = dU < u_tubeRadius;
  bool inV = dV < u_tubeRadius;

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (inU || inV) {
    float parity = mod(lineU + lineV, 2.0);
    bool uOver = parity < 0.5;

    bool useU = (inU && inV) ? uOver : inU;

    float d = useU ? dU : dV;
    float along = useU ? v : u;
    float strand = useU ? lineU : lineV;
    float fam = useU ? 0.0 : 1.0;

    float t = d / u_tubeRadius;
    float shade = t < 1.0 ? sqrt(1.0 - t * t) : 0.0;

    if (shade > 0.0) {
      int ci = 1 + int(mod(strand * 2.0 + fam, 7.0));
      ci = clamp(ci, 1, PALETTE_SIZE - 1);
      vec3 base = paletteRGB(ci);

      float overLight = (useU == uOver && inU && inV) ? 0.15 : 0.0;
      float hi = 0.5 + 0.5 * cos(along * u_flowFreq - u_flowPhase);
      float lit = shade * (0.55 + 0.45 * hi + overLight);

      if (u_modActive == 0.0) {
        // Static branch — matches CPU generate() exactly.
        rgb = min(base * lit, vec3(1.0));
      } else {
        // Animated branch — glossier moving highlight.
        rgb = mix(min(base * lit, vec3(1.0)), vec3(1.0), shade * hi * 0.35);
      }
    }
  }

  outColor = vec4(rgb, 1.0);
}
