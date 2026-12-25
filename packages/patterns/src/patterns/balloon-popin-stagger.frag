// =============================================================================
//   balloon-popin-stagger — outlined balloons popping in/out on a staggered
//   cycle (animated). Fukidashi family, animated batch #7 / pgen#3233.
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord() for
//   pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_popPhase.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_popPhase already holds the per-frame value.
//
//   VISUAL:
//     A regular grid of rounded-rectangle balloons with OPEN interiors (only
//     the outline ring is painted; the interior keeps the background so photos
//     / text can sit behind). Each cell pops in and out on a staggered cycle —
//     its scale is driven by a per-cell-phase-offset cosine of u_popPhase, so a
//     diagonal wave of balloons swells and shrinks. Outline color cycles the
//     palette per cell.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output must match
//     the CPU generate() output pixel-for-pixel. Both paths use the same cell
//     index math, the same pop scale, the same hard ring threshold (no smooth
//     anti-aliasing in the static branch), and the same palette bucketing.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   balloon-popin-stagger.ts). Uniform list MUST match buildUniforms()'s return.

// Cell size in pixels after granularity fold (= baseCell / granularity).
uniform float u_cell;

// Outline ring half-thickness as a fraction of the cell half-size.
uniform float u_outline;

// Already-modulated pop phase in radians (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at popPhase=0. NO time math.
uniform float u_popPhase;

const float BP_TWO_PI = 6.28318530717958647692;

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform. Use this rather than
  // v_uv * u_resolution for correct transform support.
  vec2 fragCoord = patternFragCoord();

  // Integer cell index + position within the cell, normalized to [-1, 1].
  vec2 cellId = floor(fragCoord / u_cell);
  vec2 local = fract(fragCoord / u_cell) * 2.0 - 1.0;

  // Staggered pop: each cell's pop argument is offset by a diagonal of its
  // index so a wave travels across the grid. cos() gives a [0,1] envelope; the
  // balloon scale shrinks toward 0 as the envelope dips (pops out).
  float stagger = (cellId.x * 0.7 + cellId.y * 0.5);
  float popArg = u_popPhase + stagger;
  float env = 0.5 + 0.5 * cos(popArg);
  // Scale never fully vanishes so a sliver of every balloon stays addressable.
  float scale = 0.25 + 0.75 * env;

  // Rounded-rect SDF (Chebyshev-ish) for the balloon body, scaled by the pop
  // envelope. radial = distance metric in [0, ~1.4] within the cell.
  vec2 q = abs(local) / scale;
  float radial = max(q.x, q.y) * 0.85 + min(q.x, q.y) * 0.15;

  // Outline color per cell from a hash of the cell index (palette[1..7]).
  float cellHash = hash21(cellId);
  int colIdx = int(cellHash * 7.0) + 1;
  colIdx = clamp(colIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 ink = paletteRGB(colIdx);

  // Ring band: paint outline where radial is within [1 - outline, 1].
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
    float ring = outer * innerMask;
    rgb = mix(base, ink, ring);
  }

  outColor = vec4(rgb, 1.0);
}
