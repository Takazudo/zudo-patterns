// =============================================================================
//   op-bulge-drift — op-art concentric squares with a drifting bulge distortion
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
//   NO TIME MATH — motion comes from host-resolved u_driftPhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_driftPhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (same warped distance, same hard ring bucketing).

// Ring period in pixels = baseRing / granularity (folded host-side).
uniform float u_ring;
// Bulge strength (how much the concentric rings swell near the center).
uniform float u_bulge;
// Host-resolved horizontal drift of the bulge center. Neutral = 0 → static. NO time math.
uniform float u_driftPhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Bulge center drifts horizontally with the phase; centered vertically.
  vec2 center = vec2(u_resolution.x * 0.5 + u_driftPhase * u_resolution.x,
                     u_resolution.y * 0.5);
  vec2 d = fragCoord - center;

  // Chebyshev (max-norm) distance gives concentric SQUARE rings (op-art look).
  float cheb = max(abs(d.x), abs(d.y));

  // Radial bulge warp: rings compress near the center, expand outward.
  float warp = cheb + u_bulge * sin(cheb / u_ring);

  float ringF = floor(warp / u_ring);
  float bucketF = ringF;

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(warp / u_ring));
  }

  outColor = vec4(rgb, 1.0);
}
