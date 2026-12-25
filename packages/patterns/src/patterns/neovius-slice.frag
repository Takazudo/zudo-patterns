// =============================================================================
//   neovius-slice — animated Neovius minimal-surface iso-slice
//   GLSL Animated Patterns epic pgen#2637, batch 35 sub pgen#2644
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash,
//   noise2d, fbm, helpers2, palette) — DO NOT redeclare. The `transform` chunk
//   provides patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_slicePhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate() exactly.
//     Same field math + hard floor() bucketing.

// Surface frequency = surfaceFreq * granularity (folded JS-side).
uniform float u_freq;

// Already-modulated z-slice position in radians. Neutral = 0 → static output
// matching CPU generate() at slicePhase=0. The shader contains NO time math.
uniform float u_slicePhase;

// Neovius field range constant (3*[-3,3] + 4*[-1,1] = [-13,13]).
const float NEOVIUS_RANGE = 13.0;

// Neovius implicit field at slice z, normalized to [0,1]. Mirrors the .ts.
float neoviusField(vec3 p) {
  float cx = cos(p.x);
  float cy = cos(p.y);
  float cz = cos(p.z);
  float v = 3.0 * (cx + cy + cz) + 4.0 * cx * cy * cz;
  return (v + NEOVIUS_RANGE) / (2.0 * NEOVIUS_RANGE); // [-13,13] -> [0,1]
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 n = (fragCoord - u_resolution * 0.5) / shortEdge * u_freq;

  vec3 p = vec3(n, u_slicePhase);
  float field = neoviusField(p);

  float f = field * float(PALETTE_SIZE);
  float bucketF = floor(f);

  // §6 u_modActive gate: static branch uses hard floor() (byte-stable vs CPU);
  // modulated branch may interpolate between adjacent palette buckets.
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
