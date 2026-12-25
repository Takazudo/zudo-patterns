// =============================================================================
//   lsystem-fern-furl — self-similar fern frond field (animated)
//   Fractals & L-Systems +8 animated (epic pgen#2957, sub pgen#2973), batch basic-162
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, palette, helpers2) — DO NOT redeclare. patternFragCoord() gives
//   pixel-space coords after the layer's pattern-param transform.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_furlPhase.
//   The host runs resolveModulatedParams BEFORE buildUniforms, so u_furlPhase
//   already holds the per-frame value (neutral 0 → static output).
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same affine-fold metric, same hard floor() bucketing.

uniform float u_furlPhase;     // host-resolved phase offset (neutral 0)
uniform float u_frondScale;    // base spatial scale = frondBase * granularity
uniform float u_iterations;    // number of affine fern folds
uniform float u_furlGain;      // band-density gain per accumulated metric

// One fern fold: reflect into the right half, apply the dominant Barnsley-fern
// affine (slight rotation + vertical stem advance), accumulating frond detail.
// Mirrors the CPU fernFold().
vec2 fernFold(vec2 p) {
  p.x = abs(p.x);
  // Stem affine: rotate ~ -2.5° via the classic 0.85 fern coefficients, lift.
  float nx = 0.85 * p.x + 0.04 * p.y;
  float ny = -0.04 * p.x + 0.85 * p.y - 0.4;
  return vec2(nx, ny);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;
  p *= u_frondScale;

  int iters = int(u_iterations);
  float metric = 0.0;
  vec2 q = p;
  for (int i = 0; i < 12; i++) {
    if (i >= iters) break;
    q = fernFold(q);
    metric += length(q);
  }

  float band = metric * u_furlGain + u_furlPhase;
  float bucketF = floor(band);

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

  outColor = vec4(rgb, 1.0);
}
