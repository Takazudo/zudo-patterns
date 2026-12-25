// =============================================================================
//   kente-shuttle-march — interlaced kente strip-weave, marching weft (animated)
//   Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2995 (African & Tribal)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved
//   u_shuttleScroll. The host (use-gpu-canvas) runs resolveModulatedParams
//   BEFORE calling buildUniforms, so u_shuttleScroll already holds the
//   per-frame value.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel. Both paths use the same normalized mapping, the same
//     hard floor() bucketing (no mix() in the static branch) and the same
//     interlace shade.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   kente-shuttle-march.ts). Uniform list MUST match buildUniforms()'s return.

// Number of vertical warp strips (warpStrips * granularity, folded JS-side).
uniform float u_warpStrips;

// Number of horizontal weft picks (weftPicks * granularity, folded JS-side).
uniform float u_weftPicks;

// Already-modulated longitudinal weft offset (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at
// shuttleScroll=0. The shader contains NO time math.
uniform float u_shuttleScroll;

// Interlace contrast — alternating warp/weft shading strength.
uniform float u_interlace;

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform.
  vec2 fragCoord = patternFragCoord();

  // Centered, short edge → 1 unit, +0.5 origin. Mirrors CPU normalization.
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float ux = (fragCoord.x - u_resolution.x * 0.5) / shortEdge + 0.5;
  float uy = (fragCoord.y - u_resolution.y * 0.5) / shortEdge + 0.5;

  float col = floor(ux * u_warpStrips);
  float row = floor(uy * u_weftPicks + u_shuttleScroll);

  // Interlace checker: warp on top for even cells, weft on top for odd.
  float overUnder = mod(mod(col + row, 2.0) + 2.0, 2.0);
  float bandRaw = col + row;

  // Warp-over cells sit slightly proud (brighter); weft-over recede.
  float shade = overUnder == 0.0 ? (1.0 + u_interlace * 0.5) : (1.0 - u_interlace);

  // §6 u_modActive gate: static output uses hard floor() (byte-stable vs CPU);
  // modulated output may interpolate between adjacent palette buckets for a
  // smoother marching weft.
  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(mod(bandRaw, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(mod(bandRaw, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE)));
    int i1 = int(mod(mod(bandRaw + 1.0, float(PALETTE_SIZE)) + float(PALETTE_SIZE), float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(uy * u_weftPicks + u_shuttleScroll));
  }

  outColor = vec4(min(rgb * shade, vec3(1.0)), 1.0);
}
