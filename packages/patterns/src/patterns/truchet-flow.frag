// =============================================================================
//   truchet-flow — flowing Truchet arcs (GLSL Animated Patterns epic pgen#2522)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord() for
//   pixel-space coordinates.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates AA edge softening, see §6 of authoring guide)
//   u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_rotPhase uniform. The
//     host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_rotPhase already holds the per-frame value.
//     Never reference u_timeSec for motion.
//
//   VISUAL
//     A Truchet tiling of quarter-circle arcs. Each tile picks one of two
//     orientations from a per-tile hash; the two quarter-circles connect across
//     tile edges into long meandering curves. u_rotPhase sweeps a diagonal wave
//     of tile flips across the grid so the curves continuously re-route.
//
//   CPU/GPU PARITY
//     When u_modActive == 0.0 the GPU output must match the CPU generate()
//     output. Both pick the tile orientation from the SAME integer hash
//     (iqint1-based hash21, mirrored in JS) and draw the arc with a HARD edge
//     (step, no smoothstep). When u_modActive == 1.0 the shader applies the
//     phase-driven flip wave and softens the arc edge for crisper animation.

// Tile size in pixels after granularity fold (= BASE_TILE / granularity).
// Higher granularity → smaller tiles (more of them). The grid-phase centering
// offset in main() uses only u_tileSize; no separate base-scale uniform needed.
uniform float u_tileSize;

// Arc line half-width as a fraction of the tile size (line thickness).
uniform float u_lineWidth;

// Already-modulated rotation phase (resolveModulatedParams ran host-side).
// Neutral = 0 → fixed hashed orientation matching CPU generate(). NO time math.
uniform float u_rotPhase;

const float TF_PI = 3.14159265358979323846;

// Distance from point `p` (in tile-local [0,1] space) to the nearest of the two
// quarter-circle arcs for a given orientation. Orientation 0 connects the
// bottom-left + top-right corners; orientation 1 connects the other diagonal.
// Returns the unsigned distance to the nearer arc centre-line (arc radius = 0.5).
float arcDistance(vec2 p, int orient) {
  // Centres of the two quarter circles, radius 0.5, sit at two opposite corners.
  vec2 cA, cB;
  if (orient == 0) {
    cA = vec2(0.0, 0.0);
    cB = vec2(1.0, 1.0);
  } else {
    cA = vec2(1.0, 0.0);
    cB = vec2(0.0, 1.0);
  }
  float dA = abs(length(p - cA) - 0.5);
  float dB = abs(length(p - cB) - 0.5);
  return min(dA, dB);
}

void main() {
  // patternFragCoord() returns pixel-space coords after the layer transform.
  vec2 fragCoord = patternFragCoord();

  // ── Granularity Root Point — scale about the canvas CENTER ──────────────────
  // Naively `grid = fragCoord / u_tileSize` pins cell (0,0) to the top-left
  // corner, so growing granularity (shrinking u_tileSize) zooms out of the corner.
  // Anchor the grid so the nearest cell boundary to the canvas center lands on
  // it: offset fragCoord by o before dividing. At granularity=1, u_tileSize==
  // u_baseTileSize; both render(default) and render({granularity:1}) produce the
  // same o (identity-at-1). MUST mirror centeredGridOrigin() in _setup.ts.
  vec2 c = u_resolution * 0.5;                           // canvas center in px
  vec2 o = c - round(c / u_tileSize) * u_tileSize;       // grid-phase offset

  // Tile lattice. cellId indexes the tile; local is the [0,1) position inside it.
  vec2 grid = (fragCoord + o) / u_tileSize;
  vec2 cellId = floor(grid);
  vec2 local = fract(grid);

  // Per-tile base orientation from an integer hash (mirrors JS iqint1/hash21).
  // The hash is intentionally seed-INDEPENDENT on BOTH paths: u_seed is forced
  // nonzero for real slugs, so mixing it here would diverge from the CPU
  // generate() static reference and break the u_modActive==0.0 byte-match.
  // (Same approach as curl-flow.) The seed still varies the palette/scheme.
  float h = hash21(cellId);
  int baseOrient = h < 0.5 ? 0 : 1;

  // Motion: a diagonal wave of flips sweeps across the grid. The wave phase at a
  // tile depends on its position along the diagonal; u_rotPhase advances it.
  // cos() wave in [-1,1]; flip the tile when the wave is in its positive half.
  // At u_rotPhase = 0 the wave term is fixed, but the static branch below
  // ignores it entirely so the byte-match reference stays the pure hash.
  int orient = baseOrient;
  if (u_modActive != 0.0) {
    float diag = cellId.x + cellId.y;
    float wave = cos(diag * 0.6 + u_rotPhase + h * TF_PI * 2.0);
    if (wave > 0.0) {
      orient = 1 - baseOrient; // flip
    }
  }

  float d = arcDistance(local, orient);

  // Arc colour cycles through the palette per tile so connected curves are tinted.
  // h selects a foreground colour (palette indices 1..7), bg is palette 0.
  int colorIdx = int(h * 7.0) + 1;
  colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);
  vec3 bg = paletteRGB(0);
  vec3 fg = paletteRGB(colorIdx);

  // Line mask: inside the half-width band around the arc centre-line.
  float lw = u_lineWidth;

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — HARD edge (step), byte-identical to CPU generate().
    float mask = 1.0 - step(lw, d);
    rgb = mix(bg, fg, mask);
  } else {
    // Animated branch — soften the arc edge for crisp anti-aliased curves.
    float aa = fwidth(d) * 1.5 + 1.0e-5;
    float mask = 1.0 - smoothstep(lw - aa, lw + aa, d);
    rgb = mix(bg, fg, mask);
  }

  outColor = vec4(rgb, 1.0);
}
