// =============================================================================
//   rolling-scallop-tide — staggered scallop scales rolling sideways (animated)
//   Batch 280 — waves-scallops +5 (animated)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare.
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//   u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but MUST
//   NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_rollPhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_rollPhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (same scale grid, same ring index, same hard
//   floor() bucketing).

// Scallop scale radius in pixels = baseRadius / granularity (folded host-side).
uniform float u_scale;
// Number of concentric rings per scale.
uniform float u_rings;
// Host-resolved horizontal roll, in scale-widths. Neutral = 0 → static. NO time math.
uniform float u_rollPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Scale lattice: rows of half-overlapping semicircle scales. Columns are
  // spaced by u_scale; alternate rows offset by half a column. The host-resolved
  // roll shifts the column coordinate sideways (in scale-widths).
  float colW = u_scale;
  float rowH = u_scale * 0.5;

  float fy = fragCoord.y / rowH;
  float row = floor(fy);
  // Stagger alternate rows by half a column.
  float rowOffset = mod(row, 2.0) * 0.5;

  float fx = fragCoord.x / colW + u_rollPhase + rowOffset;

  // Each scale "owns" the disc whose center is the nearest column line in the
  // row band above (seigaiha scales emanate from the row line below the cell).
  float col = floor(fx + 0.5);
  float cx = (col - rowOffset - u_rollPhase) * colW;
  float cy = row * rowH;

  float dx = fragCoord.x - cx;
  float dy = fragCoord.y - cy;
  float dist = sqrt(dx * dx + dy * dy) / u_scale;

  // Ring index: scale the normalized distance by ring count, floor into bands.
  float ringF = floor(dist * u_rings);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(ringF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    float fcont = dist * u_rings;
    int i0 = int(mod(floor(fcont), float(PALETTE_SIZE)));
    int i1 = int(mod(floor(fcont) + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(fcont));
  }

  outColor = vec4(rgb, 1.0);
}
