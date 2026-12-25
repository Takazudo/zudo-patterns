// =============================================================================
//   caustics — underwater light caustics (GLSL Animated Patterns epic pgen#2522)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2)
//   — DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates palette smoothing, see §6 of authoring guide)
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_driftPhase uniform.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_driftPhase already holds the per-frame value.
//     Never reference u_timeSec for motion.
//
//   VISUAL:
//     Bright web-like veins of light as on a pool floor. Two octaves of
//     `1 - abs(noise)` ridges, sharpened with pow(), multiplied together so
//     only where both octaves are near a zero-crossing does a bright vein
//     appear. driftPhase drifts the two noise layers in opposite directions
//     so the caustics shimmer and flow. The resulting [0,1] intensity is
//     mapped to the cool foreground palette over the deep background color.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output matches the CPU generate()
//     intensity→palette bucketing (clamp-on-normalized, hard floor()). When
//     u_modActive == 1.0 the shader may smoothly mix() adjacent buckets.

// Spatial frequency of the caustic noise field (after granularity fold).
// Higher → finer, denser veins.
uniform float u_scale;

// PRE-granularity scale (u_scale BEFORE * granularity). Used ONLY to anchor the
// granularity zoom about the canvas center — see the "Granularity Root Point"
// block in main(). At granularity=1, u_scale == u_baseScale and the recenter
// term vanishes (identity-at-1, byte-matches CPU generate()).
uniform float u_baseScale;

// Ridge sharpness exponent. Higher → thinner, brighter veins.
uniform float u_sharpness;

// Already-modulated drift phase (resolveModulatedParams ran host-side).
// Neutral = 0 → static caustics matching CPU generate() at driftPhase=0.
// The shader contains NO time math.
uniform float u_driftPhase;

// Single layered-ridge caustic intensity in [0,1]. Mirrors the CPU helper.
float causticIntensity(vec2 p, float phase, float sharpness) {
  // Two drifting noise layers moving in opposite directions.
  vec2 d1 = vec2(phase, phase * 0.6);
  vec2 d2 = vec2(-phase * 0.8, phase);

  // 1 - abs(noise): bright where noise crosses zero → web-like ridge lines.
  float r1 = 1.0 - abs(fbm(p + d1, 3.0));
  float r2 = 1.0 - abs(fbm(p * 1.9 + 7.3 + d2, 3.0));

  // Sharpen each ridge then combine across octaves (product keeps only the
  // veins where BOTH layers are near a crossing → glowing intersections).
  r1 = pow(clamp(r1, 0.0, 1.0), sharpness);
  r2 = pow(clamp(r2, 0.0, 1.0), sharpness);

  return clamp(r1 * r2, 0.0, 1.0);
}

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform.
  vec2 fragCoord = patternFragCoord();

  // Normalize to a stable noise domain. Divide by the shorter side so the
  // caustic scale is aspect-independent (non-empty at 1280×600 AND 400×400).
  float minDim = min(u_resolution.x, u_resolution.y);

  // ── Granularity Root Point — scale about the canvas CENTER ──────────────────
  // Recenter uv by c before folding u_scale, then add back c * u_baseScale. The
  // recenter term is (granularity−1)-shaped — at granularity=1, u_scale ==
  // u_baseScale and wp == uv * u_scale exactly (identity-at-1, byte-matches CPU
  // generate()). MUST mirror centeredCoord() in _setup.ts float-for-float so the
  // u_modActive==0.0 static branch byte-matches the CPU twin. The per-seed offset
  // is added AFTER the center anchor (CPU uses a seeded noise field instead).
  vec2 uv = fragCoord / minDim;
  vec2 c = (0.5 * u_resolution) / minDim;          // canvas-center in uv space
  vec2 p = (uv - c) * u_scale + c * u_baseScale + vec2(u_seed * 31.7, u_seed * 17.3);

  float intensity = causticIntensity(p, u_driftPhase, u_sharpness);

  // Map intensity [0,1] → palette bucket. Bucket 0 is the deep base; higher
  // buckets are progressively brighter veins of light.
  float f = intensity * float(PALETTE_SIZE);
  float bucketF = floor(f);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket via floor + clamp; must match CPU exactly.
    int bucket = int(bucketF);
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets so the
    // shimmering caustics blend instead of stepping.
    int i0 = clamp(int(bucketF), 0, PALETTE_SIZE - 1);
    int i1 = clamp(int(bucketF) + 1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
  }

  outColor = vec4(rgb, 1.0);
}
