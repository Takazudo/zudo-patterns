// =============================================================================
//   cafe-wall-breathe — café-wall illusion whose row offsets breathe in and out
//   Batch 281 — optical-illusions +5 (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_breathePhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_breathePhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (same row offset, same hard tile bucketing).

// Tile size in pixels = baseTile / granularity (folded host-side).
uniform float u_tile;
// Mortar line thickness fraction of the tile (0..0.5).
uniform float u_mortar;
// Host-resolved breathing amount of the per-row shift. Neutral = 0 → static. NO time math.
uniform float u_breathePhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Row index (integer band) along Y.
  float rowF = floor(fragCoord.y / u_tile);
  // Alternating rows shift in opposite directions; breathing scales the shift.
  float dir = mod(rowF, 2.0) < 1.0 ? 1.0 : -1.0;
  float rowShift = dir * u_breathePhase * u_tile;

  float xs = fragCoord.x + rowShift;
  float colF = floor(xs / u_tile);

  // Mortar test: thin band between tiles maps to palette[0] (the mortar color).
  vec2 cellUv = vec2(fract(xs / u_tile), fract(fragCoord.y / u_tile));
  bool mortar = cellUv.x < u_mortar || cellUv.x > 1.0 - u_mortar ||
                cellUv.y < u_mortar || cellUv.y > 1.0 - u_mortar;

  // Checker parity selects one of two tile colors (palette 1 vs 2-ish).
  float parity = mod(colF + rowF, 2.0);
  // Continuous value used for cyclic bucketing parity-with-CPU.
  float val = mortar ? 0.0 : (parity < 1.0 ? 1.0 : 4.0);
  float bucketF = floor(val);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    // Mortar stays crisp; tiles may soften slightly when animated.
    float t = mortar ? 0.0 : fract(val);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), t);
  }

  outColor = vec4(rgb, 1.0);
}
