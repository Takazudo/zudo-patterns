// =============================================================================
//   check-glide-shift — checkerboard gliding diagonally (animated)
//   GLSL Animated Patterns — checks-plaids batch (basic-145, pgen#2944)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_slide.
//   The host (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms,
//   so u_slide already holds the per-frame value. Neutral = 0 → static output.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() output pixel-for-pixel. Both paths use the same cell quantization
//   and the same hard parity test — no mix() in the static branch.

// Cell size in pixels = baseCell * granularity. Drives the check scale.
uniform float u_cellScale;
// Pre-granularity base cell — Granularity Root Point recenter term (see below).
uniform float u_baseCellScale;
// Already-modulated diagonal glide offset (in cells). NO time math here.
uniform float u_slide;
// Foreground palette index for the lit checks (0..6 over fg slice 1..7).
uniform float u_fgIndex;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Granularity Root Point: anchor the cell scale about the canvas center so the
  // central check stays fixed as granularity changes (identity at granularity=1).
  vec2 c = u_resolution * 0.5;
  vec2 wp = (fragCoord - c) + c * (u_baseCellScale / u_cellScale);
  // Diagonal glide: shift both axes by u_slide cells.
  vec2 cellf = wp / u_cellScale + vec2(u_slide, u_slide);

  vec2 cell = floor(cellf);
  float parity = mod(cell.x + cell.y, 2.0);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard parity, must match CPU generate() exactly.
    int idx = (parity < 0.5) ? 0 : int(u_fgIndex) + 1;
    idx = clamp(idx, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(idx);
  } else {
    // Animated branch — identical buckets (no inter-cell blend keeps the crisp
    // check edge), parity already carries the motion via u_slide.
    int idx = (parity < 0.5) ? 0 : int(u_fgIndex) + 1;
    idx = clamp(idx, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
