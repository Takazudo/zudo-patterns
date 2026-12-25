// =============================================================================
//   tube-truchet — 3D round pipes laid as truchet quarter-arcs (animated)
//   GLSL Animated Patterns epic pgen#2637, batch 36 sub pgen#2645
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//   `hash` provides hash21(); `helpers2` provides rot2().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_flowPhase.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_flowPhase already holds the per-frame value.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output matches the
//     CPU generate() output: same truchet orientation hash, same nearer-arc
//     distance, same round shade, same flowing-highlight formula at flowPhase.
//     The animated branch adds a brighter moving highlight via mix().
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   tube-truchet.ts). Uniform list MUST match buildUniforms().

// Number of truchet cells across the short edge = BASE_CELLS * granularity.
uniform float u_cells;

// Tube radius as a fraction of cell size (TUBE_RADIUS_FRAC * tubeRadius).
uniform float u_tubeRadius;

// Already-modulated flow phase in radians (resolveModulatedParams ran host-side).
// Neutral = 0 → static output. NO time math.
uniform float u_flowPhase;

const float TT_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float cellPx = shortEdge / u_cells;

  vec2 g = fragCoord / cellPx;
  vec2 cell = floor(g);
  vec2 c = g - cell;

  // Truchet orientation: which diagonal the two quarter-arcs hug.
  bool orient = hash21(cell) < 0.5;
  vec2 ctr0 = orient ? vec2(0.0, 0.0) : vec2(1.0, 0.0);
  vec2 ctr1 = orient ? vec2(1.0, 1.0) : vec2(0.0, 1.0);

  float d0 = abs(length(c - ctr0) - 0.5);
  float d1 = abs(length(c - ctr1) - 0.5);

  float over = hash21(cell + vec2(7.3, 1.1)) < 0.5 ? 1.0 : 0.0;

  float d;
  float ang;
  float overSel;
  if (d0 < d1) {
    d = d0;
    ang = atan(c.y - ctr0.y, c.x - ctr0.x);
    overSel = 1.0 - over;
  } else {
    d = d1;
    ang = atan(c.y - ctr1.y, c.x - ctr1.x);
    overSel = over;
  }
  float along = mod(ang + TT_TWO_PI, TT_TWO_PI);

  float t = d / u_tubeRadius;
  float shade = t < 1.0 ? sqrt(1.0 - t * t) : 0.0;

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (shade > 0.0) {
    // Strand color from cell + over/under ordering (depth contrast).
    int ci = 1 + int(mod(cell.x * 3.0 + cell.y * 5.0 + overSel * 2.0, 7.0));
    ci = clamp(ci, 1, PALETTE_SIZE - 1);
    vec3 base = paletteRGB(ci);

    // Flowing highlight band along the arc length.
    float hi = 0.5 + 0.5 * cos(along * 3.0 - u_flowPhase);

    if (u_modActive == 0.0) {
      // Static branch — matches CPU generate() exactly (flowPhase folded in,
      // no extra smoothing).
      float lit = shade * (0.55 + 0.45 * hi);
      rgb = base * lit;
    } else {
      // Animated branch — boost the moving highlight for a glossier pump.
      float lit = shade * (0.55 + 0.45 * hi);
      vec3 glossy = mix(base * lit, vec3(1.0), shade * hi * 0.35);
      rgb = glossy;
    }
  }

  outColor = vec4(rgb, 1.0);
}
