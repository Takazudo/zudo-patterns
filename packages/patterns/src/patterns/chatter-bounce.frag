// =============================================================================
//   chatter-bounce — chained dialogue balloons bouncing (animated).
//   Fukidashi family, animated batch #7 / pgen#3233.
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_bouncePhase.
//
//   VISUAL:
//     Rows of round outlined dialogue balloons, chained left-to-right. Each
//     balloon bounces vertically; the bounce phase increments along the chain
//     (column index), so a Mexican-wave of bounces ripples across each row.
//     Interiors are OPEN (only the outline ring is painted). Outline color
//     cycles the palette per cell.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(): same
//     cell math, same bounce offset, same hard ring threshold, same palette.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   chatter-bounce.ts). Uniform list MUST match buildUniforms()'s return.

// Cell size in pixels after granularity fold (= baseCell / granularity).
uniform float u_cell;

// Balloon radius as a fraction of the cell half-size.
uniform float u_radius;

// Outline ring half-thickness as a fraction of the radius.
uniform float u_outline;

// Already-modulated bounce phase in radians (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate(). NO time math.
uniform float u_bouncePhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 cellId = floor(fragCoord / u_cell);
  vec2 local = fract(fragCoord / u_cell) * 2.0 - 1.0;

  // Chained bounce: phase advances along the column index so the wave travels
  // left-to-right; rows are offset by a half-step so adjacent rows interleave.
  float chain = cellId.x * 0.9 + cellId.y * 0.45;
  float bounce = sin(u_bouncePhase + chain);
  // Push the balloon up/down within its cell — abs() so it bounces off both
  // extremes (a ball bouncing on a floor reads as |sin|-ish, but a plain sine
  // gives a gentler chatter; keep it plain for a smooth oscillation).
  float offsetY = bounce * 0.55;

  // Circular balloon SDF centered with the vertical bounce offset applied.
  vec2 p = vec2(local.x, local.y - offsetY);
  float radial = length(p) / u_radius;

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
    // Animated branch — soft anti-aliased ring for a smoother bounce.
    float aa = u_outline * 0.5;
    float outer = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
    float innerMask = smoothstep(inner - aa, inner + aa, radial);
    rgb = mix(base, ink, outer * innerMask);
  }

  outColor = vec4(rgb, 1.0);
}
