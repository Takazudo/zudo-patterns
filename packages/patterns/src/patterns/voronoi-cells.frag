// =============================================================================
//   voronoi-cells — breathing Worley/Voronoi cells
//   GLSL Animated Patterns epic pgen#2522, sub pgen#2531
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord(); the
//   `hash` chunk provides hash21()/hash22(); `helpers2` provides voronoiF1F2()
//   (an un-jittered reference — this shader inlines a jittered variant so the
//   feature points can orbit by u_jitterPhase).
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates border smoothing, see §6 of authoring guide)
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_jitterPhase uniform.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_jitterPhase already holds the per-frame value.
//     Never reference u_timeSec for motion.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output matches
//     the CPU generate() output: hard step() border, flat cell color by cell
//     hash. When u_modActive == 1.0 the border is anti-aliased via smoothstep.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   voronoi-cells.ts) — list MUST match buildUniforms()'s return order.

// Number of cells across the canvas' shorter axis (= BASE_CELL_DENSITY * granularity).
uniform float u_cellDensity;

// PRE-granularity cell density — used to anchor the lattice zoom about the canvas
// center so granularity scales symmetrically (see pattern-spec §"Granularity Root Point").
uniform float u_baseCellScale;

// Anti-aliased border width in cell units (F2−F1 edge threshold).
uniform float u_borderWidth;

// Per-cell feature-point orbit radius (fraction of a cell).
uniform float u_orbitRadius;

// Already-modulated global jitter phase in radians (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate(). NO time math.
uniform float u_jitterPhase;

const float VC_TWO_PI = 6.28318530717958647692;

void main() {
  // patternFragCoord() returns pixel-space coords after the layer transform.
  vec2 fragCoord = patternFragCoord();

  // Map pixels → cell-space, anchored about the canvas center so granularity
  // scales the Voronoi lattice symmetrically (Granularity Root Point fix).
  // Mirrors centeredCoord() in _setup.ts: wp = (uv - c)*scale + c*baseScale,
  // where uv = fragCoord/shortSide, c = (res*0.5)/shortSide.
  // At granularity=1 scale==baseCellScale and the recenter term vanishes (identity-at-1).
  float shortSide = min(u_resolution.x, u_resolution.y);
  float scale = u_cellDensity / shortSide;    // = baseCellScale * granularity / shortSide
  float baseScale = u_baseCellScale / shortSide;
  vec2 uv = fragCoord / shortSide;
  vec2 c_uv = (u_resolution * 0.5) / shortSide;
  vec2 p = (uv - c_uv) * u_cellDensity + c_uv * u_baseCellScale;

  vec2 baseCell = floor(p);
  vec2 f = fract(p);

  float f1 = 8.0;        // nearest distance
  float f2 = 8.0;        // second-nearest distance
  vec2 f1Cell = baseCell;

  // 3×3 neighbourhood scan with jittered (orbiting) feature points.
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 cell = baseCell + vec2(float(i), float(j));
      vec2 h = hash22(cell);
      // Orbit the feature point: per-cell phase keeps cells out of sync.
      float cellPhase = (h.x + h.y) * VC_TWO_PI;
      float ang = u_jitterPhase + cellPhase;
      vec2 feature = vec2(float(i), float(j)) + h
                   + vec2(cos(ang) * (h.x - 0.5), sin(ang) * (h.y - 0.5)) * u_orbitRadius;
      vec2 diff = feature - f;
      float d = length(diff);
      if (d < f1) {
        f2 = f1;
        f1 = d;
        f1Cell = cell;
      } else if (d < f2) {
        f2 = d;
      }
    }
  }

  // Cell color by F1 cell hash → palette fg bucket [1..7].
  float cellHash = hash21(f1Cell);
  int bucket = 1 + int(min(6.0, floor(cellHash * 7.0)));
  vec3 cellColor = paletteRGB(bucket);
  vec3 bgColor = paletteRGB(0);

  // Border = F2−F1 edge. Thin edge (small F2−F1) ⇒ near a cell boundary.
  float edge = f2 - f1;

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard border, byte-matches CPU generate():
    // edge < borderWidth → border (bg), else cell color.
    // step(u_borderWidth, edge) == 1.0 when edge >= borderWidth (cell), so
    // 1.0 - step(...) == 1.0 only when edge < borderWidth — the strict `<`
    // the CPU uses (avoids the edge == borderWidth boundary mismatch).
    float isBorder = 1.0 - step(u_borderWidth, edge);
    rgb = mix(cellColor, bgColor, isBorder);
  } else {
    // Animated branch — anti-aliased border via smoothstep for crisp,
    // breathing edges as the feature points orbit.
    float border = 1.0 - smoothstep(u_borderWidth, u_borderWidth * 2.0, edge);
    rgb = mix(cellColor, bgColor, border);
  }

  outColor = vec4(rgb, 1.0);
}
