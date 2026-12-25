// =============================================================================
//   braid-luster-cascade — three-strand braid with a shimmer luster flowing
//   along the braid (animated)
//   Knots, Braids & Interlace +8 (animated), batch basic-158, epic pgen#2956
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   NO TIME MATH — motion comes from host-resolved u_braidLusterPhase. The host
//   runs resolveModulatedParams BEFORE buildUniforms so it already holds the
//   per-frame value. u_timeSec is available but MUST NOT be used for motion.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same band math, same hard floor() bucketing.

uniform float u_braidLusterPhase; // shimmer travel offset along the braid
uniform float u_cellScale;        // base braid period * granularity
uniform float u_strandCount;      // number of strands in the braid weave
uniform float u_lusterGain;       // shimmer brightness gain

const float BLC_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);

  // Normalized to braid units (period = u_cellScale px).
  vec2 uv = fragCoord / u_cellScale;

  // Plaited weave coordinate: the strand index cycles across X, the over/under
  // crossing follows a sine in Y. Combine into a single band coordinate.
  float strand = floor(uv.x * u_strandCount);
  float cross = sin((uv.x + uv.y) * BLC_TWO_PI) * 0.5 + 0.5;
  float band = strand + uv.y + u_braidLusterPhase;

  float bucketF = floor(band);

  // Luster: a moving highlight that flows along the braid with the phase.
  float luster = 0.5 + 0.5 * sin((uv.y - u_braidLusterPhase) * BLC_TWO_PI);
  float shade = mix(1.0 - u_lusterGain * 0.5, 1.0, mix(cross, luster, 0.5));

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb * shade, 1.0);
}
