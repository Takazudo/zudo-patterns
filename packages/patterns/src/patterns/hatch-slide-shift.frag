// =============================================================================
//   hatch-slide-shift — diagonal crosshatch lines sliding (animated)
//   Batch 276 — stripes-lines +5 (animated)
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
//   NO TIME MATH — motion comes from host-resolved u_slidePhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_slidePhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel. Two diagonal hatch families (x+y and x−y) each
//   contribute a thin line via a frac < u_lineFrac threshold; both slide by the
//   host phase. Line color cycles through fg palette[1..7]; background fills the
//   gaps.

// Hatch period in pixels = stripeWidth / granularity (folded host-side).
uniform float u_hatchScale;
// Fraction of each period that is the colored hatch line.
uniform float u_lineFrac;
// Host-resolved slide offset (hatch units). Neutral = 0 → static. NO time math.
uniform float u_slidePhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Two diagonal families: one along (x+y), one along (x−y).
  float bandA = (fragCoord.x + fragCoord.y) / u_hatchScale + u_slidePhase;
  float bandB = (fragCoord.x - fragCoord.y) / u_hatchScale + u_slidePhase;

  float fracA = fract(bandA);
  float fracB = fract(bandB);
  bool lineA = fracA < u_lineFrac;
  bool lineB = fracB < u_lineFrac;

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (lineA || lineB) {
    // Pick the band index from whichever family is the active line (A wins ties).
    float bucketF = lineA ? floor(bandA) : floor(bandB);
    if (u_modActive == 0.0) {
      // Static branch — hard hatch color cycling through fg palette[1..7].
      int bucket = int(mod(bucketF, float(PALETTE_SIZE - 1)));
      bucket = clamp(bucket + 1, 1, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    } else {
      // Animated branch — smooth crossfade between adjacent fg hatch colors.
      float frac = lineA ? fracA : fracB;
      int i0 = int(mod(bucketF, float(PALETTE_SIZE - 1)));
      int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE - 1)));
      i0 = clamp(i0 + 1, 1, PALETTE_SIZE - 1);
      i1 = clamp(i1 + 1, 1, PALETTE_SIZE - 1);
      rgb = mix(paletteRGB(i0), paletteRGB(i1), frac / u_lineFrac);
    }
  }

  outColor = vec4(rgb, 1.0);
}
