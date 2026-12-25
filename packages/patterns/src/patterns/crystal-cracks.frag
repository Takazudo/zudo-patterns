// =============================================================================
//   crystal-cracks — crystalline faceted facets with glowing edges
//   GLSL Animated Patterns epic pgen#2522, Wave 3 / pgen#2532
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2)
//   — DO NOT redeclare them. The `transform` chunk provides patternFragCoord()
//   for pixel-space coordinates; the `helpers2` chunk provides voronoiF1F2()
//   and rot2().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_edgePhase.
//
//   VISUAL: clean polygonal crystal facets. Each Voronoi cell is a flat facet
//   tinted by its cell-hash → palette index. The F2 - F1 edge field draws thin
//   bright glowing borders between facets, like cracked crystal / stained glass.
//   This is deliberately DISTINCT from `glass` (fractal blurred shards): here
//   the look is sharp polygonal faceting with luminous edges.
//
//   MOTION: u_edgePhase (host-resolved) does two things —
//     1. drifts the per-cell feature seeds (rotates the lattice sample point),
//        so facets slowly shimmer/re-shape;
//     2. pulses the edge-glow sharpness via a cos() term so the cracks breathe.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 (no active modulation) the cell
//   tint uses a hard floor()-bucketed palette index — byte-stable vs the CPU
//   generate(). When u_modActive == 1.0 the same bucketing is used for the
//   facet fill, but the edge glow may pulse with edgePhase for smoother motion.

// Voronoi lattice frequency in cells per pixel (= baseFreq * granularity,
// pre-multiplied JS-side in buildUniforms).
uniform float u_cellFreq;

// PRE-granularity lattice frequency — used to anchor the lattice zoom about the
// canvas center so granularity scales symmetrically (Granularity Root Point fix).
uniform float u_baseCellFreq;

// Edge glow thickness control (larger = thinner, sharper edges). The F2-F1
// edge field is fed through smoothstep with this width.
uniform float u_edgeWidth;

// Edge brightness — how strongly the glowing facet borders blend toward white.
uniform float u_edgeGlow;

// Host-resolved animation phase (radians). Neutral = 0 → static output that
// matches the CPU generate() at edgePhase=0. NO time math here.
uniform float u_edgePhase;

void main() {
  // Pixel-space coordinate after the layer's pattern-param transform.
  vec2 fragCoord = patternFragCoord();

  // Sample point in Voronoi-lattice space. The seed offset decorrelates the
  // lattice per pattern slug. edgePhase slowly rotates + drifts the sample
  // point so the facet feature points wander (shimmer) over the loop.
  // Anchor the lattice zoom about the canvas center so granularity scales
  // symmetrically (Granularity Root Point fix). Formula mirrors the CPU:
  //   p = (fragCoord - center)*u_cellFreq + center*u_baseCellFreq + seedOffset
  // At granularity=1, u_cellFreq==u_baseCellFreq and the recenter vanishes (identity-at-1).
  vec2 center = u_resolution * 0.5;
  vec2 seedOffset = vec2(u_seed * 137.13, u_seed * 911.7);
  vec2 p = (fragCoord - center) * u_cellFreq + center * u_baseCellFreq + seedOffset;
  // Gentle drift of the lattice: rotate the sample point by a small angle and
  // translate it. At edgePhase=0 this is the identity (rot2(0)=I, offset=0).
  p = rot2(u_edgePhase * 0.05) * p + vec2(sin(u_edgePhase), cos(u_edgePhase)) * 0.25;

  // Worley F1/F2 + cell hash. .x = nearest dist, .y = 2nd-nearest, .z = cell id.
  vec3 v = voronoiF1F2(p);
  float edgeField = v.y - v.x;   // 0 at facet borders, grows toward cell centres
  float cellId = v.z;            // [0,1) hash of the owning cell

  // ── Facet fill: cell-hash → palette index, hard floor() bucket ────────────
  // Map the cell hash across the 7 foreground palette colours (indices 1..7),
  // leaving index 0 (bg) out so facets always read as foreground content.
  // Flat facets in BOTH branches — the facet fill is always a hard floor()
  // bucket (no fill mixing), so the cell tint matches CPU generate() exactly.
  float bucketF = floor(cellId * float(PALETTE_SIZE - 1));
  int idx = clamp(int(bucketF) + 1, 1, PALETTE_SIZE - 1); // 1..7 foreground
  vec3 facet = paletteRGB(idx);

  // ── Glowing facet borders from the F2 - F1 edge field ─────────────────────
  // edgeField is near 0 exactly on the boundary between two cells. Invert it
  // through smoothstep to get a thin bright line. u_edgeWidth controls how far
  // the glow bleeds from the crack.
  float edge = 1.0 - smoothstep(0.0, u_edgeWidth, edgeField);

  // §6 u_modActive gate: the static branch (u_modActive == 0.0) uses a hard,
  // un-pulsed edge so the GPU static render byte-matches CPU generate() at
  // edgePhase=0. The animated branch pulses the edge sharpness with cos() for
  // the shimmering "breathing crack" motion. cos() keeps it seamless over the
  // loop (edgePhase=0 → pulse=1).
  float pulse;
  if (u_modActive == 0.0) {
    pulse = 1.0;
  } else {
    pulse = 0.65 + 0.35 * cos(u_edgePhase);
  }

  // Compose: flat facet fill, then blend the bright crack on top.
  vec3 edgeColor = mix(facet, vec3(1.0), 0.85);     // bright, slightly tinted crack
  vec3 rgb = mix(facet, edgeColor, clamp(edge * u_edgeGlow * pulse, 0.0, 1.0));

  outColor = vec4(rgb, 1.0);
}
