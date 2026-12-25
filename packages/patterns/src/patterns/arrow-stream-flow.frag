// =============================================================================
//   arrow-stream-flow — rows of chevron arrows streaming sideways (animated)
//   Batch 279 — zigzag-chevron +5 (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_flowPhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_flowPhase already holds the per-frame value (default 0 → static).
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output uses the same hard
//   floor() row/cell bucketing as the CPU generate().

// Arrow cell size in pixels = cellSize / granularity (folded host-side).
uniform float u_cellScale;
// Arrowhead thickness as a fraction of the cell (V band width).
uniform float u_thickness;
// Host-resolved horizontal stream offset, in cells. Neutral = 0 → static.
uniform float u_flowPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Stream the field horizontally by shifting x by whole+fractional cells.
  float sx = fragCoord.x + u_flowPhase * u_cellScale;
  float row = floor(fragCoord.y / u_cellScale);

  // Within-cell coords (0..1).
  float lx = fract(sx / u_cellScale);
  float ly = fract(fragCoord.y / u_cellScale);

  // Chevron arrowhead: a forward-pointing V. The arrow ink is where the local
  // y is close to the folded V of local x.
  float v = abs(lx - 0.5) * 2.0;          // 0 at center, 1 at edges
  float dist = abs(ly - v);                // distance to the V crease
  bool ink = dist < u_thickness;

  vec3 rgb;
  // Row index selects a foreground color; background = palette 0.
  float rowF = mod(row, float(PALETTE_SIZE - 1));
  int rowBucket = clamp(int(rowF) + 1, 1, PALETTE_SIZE - 1);

  if (u_modActive == 0.0) {
    // Static branch — hard ink/background decision, matches CPU generate().
    rgb = ink ? paletteRGB(rowBucket) : paletteRGB(0);
  } else {
    // Animated branch — soften the arrow edge between bg and the row color.
    float aa = smoothstep(u_thickness, u_thickness * 0.5, dist);
    rgb = mix(paletteRGB(0), paletteRGB(rowBucket), aa);
  }

  outColor = vec4(rgb, 1.0);
}
