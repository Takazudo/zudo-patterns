// =============================================================================
//   comic-balloon-pop-grid — grid of balloons popping in a traveling wave
//   (animated). Fukidashi family, animated batch #7 / pgen#3233.
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_popPhase.
//
//   VISUAL:
//     A square grid of round outlined comic balloons with OPEN interiors. A pop
//     wave travels OUTWARD from the grid origin: each balloon's pop scale is a
//     cosine of (popPhase − distance·freq), so concentric rings of balloons
//     swell and shrink in sequence. Outline color cycles the palette per cell.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(): same
//     cell math, same traveling-wave pop scale, same hard ring threshold (no AA
//     in the static branch), same palette bucketing.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   comic-balloon-pop-grid.ts). Uniform list MUST match buildUniforms()'s return.

// Cell size in pixels after granularity fold (= baseCell / granularity).
uniform float u_cell;

// Balloon radius as a fraction of the cell half-size.
uniform float u_radius;

// Outline ring half-thickness as a fraction of the radius.
uniform float u_outline;

// Spatial frequency of the traveling pop wave across cells.
uniform float u_waveFreq;

// Already-modulated pop phase in radians (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate(). NO time math.
uniform float u_popPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 cellId = floor(fragCoord / u_cell);
  vec2 local = fract(fragCoord / u_cell) * 2.0 - 1.0;

  // Traveling wave outward from the grid origin (cell 0,0). The cell distance
  // (in cell units) lags the pop phase, so rings of balloons pop in sequence.
  float dist = length(cellId);
  float wave = cos(u_popPhase - dist * u_waveFreq);
  float env = 0.5 + 0.5 * wave;
  // Scale keeps a small floor so a sliver of every balloon stays addressable.
  float scale = 0.3 + 0.7 * env;

  // Circular balloon SDF, scaled by the pop envelope.
  float radial = length(local) / (u_radius * scale);

  // Outline color per cell from a hash of the cell index (palette[1..7]).
  float cellHash = hash21(cellId);
  int colIdx = int(cellHash * 7.0) + 1;
  colIdx = clamp(colIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 ink = paletteRGB(colIdx);

  float inner = 1.0 - u_outline;

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard ring threshold (no AA), must match CPU exactly.
    bool onRing = (radial <= 1.0) && (radial >= inner);
    rgb = onRing ? ink : base;
  } else {
    // Animated branch — soft anti-aliased ring for a smoother pop.
    float aa = u_outline * 0.5;
    float outer = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
    float innerMask = smoothstep(inner - aa, inner + aa, radial);
    rgb = mix(base, ink, outer * innerMask);
  }

  outColor = vec4(rgb, 1.0);
}
