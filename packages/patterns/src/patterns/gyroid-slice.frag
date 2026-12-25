// =============================================================================
//   gyroid-slice — animated gyroid minimal-surface iso-slice
//   GLSL Animated Patterns epic pgen#2637, batch 35 sub pgen#2644
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_slicePhase.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_slicePhase already holds the per-frame value.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match the CPU generate()
//     output pixel-for-pixel. Both paths use the same gyroidField() math and
//     the same hard floor() bucketing — no mix() in the static branch.

// Surface frequency = surfaceFreq * granularity (folded JS-side in buildUniforms).
uniform float u_freq;

// Already-modulated z-slice position in radians (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at
// slicePhase=0. The shader contains NO time math.
uniform float u_slicePhase;

// Gyroid implicit field at slice z, normalized to [0,1]. Mirrors gyroidField()
// in gyroid-slice.ts term-for-term.
float gyroidField(vec3 p) {
  float v = sin(p.x) * cos(p.y)
          + sin(p.y) * cos(p.z)
          + sin(p.z) * cos(p.x);
  return (v + 3.0) / 6.0; // [-3,3] -> [0,1]
}

void main() {
  vec2 fragCoord = patternFragCoord();

  // Normalize: short edge → 1 unit centered at origin, then scale by frequency.
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 n = (fragCoord - u_resolution * 0.5) / shortEdge * u_freq;

  vec3 p = vec3(n, u_slicePhase);
  float field = gyroidField(p);

  float f = field * float(PALETTE_SIZE);
  float bucketF = floor(f);

  // §6 u_modActive gate: static output uses hard floor() (byte-stable vs CPU);
  // modulated output may interpolate between adjacent palette buckets.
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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
  }

  outColor = vec4(rgb, 1.0);
}
