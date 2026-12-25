// =============================================================================
//   weave-thread-shimmer-cross — over/under weave with shimmer (animated)
//   Checks & Plaids family, batch basic-145 (epic pgen#2934)
// =============================================================================
//
//   Lib chunks prepended by loader — DO NOT redeclare. patternFragCoord() from
//   transform. NO TIME MATH — motion comes from host-resolved u_shimmerPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same centered normalization, same plain-weave
//   parity, same shimmer-band test, same hard floor() bucketing.
//
//   Uniform list MUST match buildUniforms() return order.

uniform float u_threadScale;   // threads * granularity
uniform float u_shimmerPhase;  // host-resolved diagonal shimmer offset (neutral = 0)

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float row = floor(p.y * u_threadScale);
  float col = floor(p.x * u_threadScale);

  // Plain-weave parity (warp up vs weft up).
  float warpUp = mod(col + row, 2.0);
  float base = warpUp == 0.0 ? 1.0 : 4.0;

  // Diagonal shimmer band — brighten when band index lands in the leading window.
  float shimmerBand = mod(col + row + floor(u_shimmerPhase), float(PALETTE_SIZE));
  float lit = shimmerBand < 2.0 ? 2.0 : 0.0;

  float bandF = base + lit;

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(u_shimmerPhase));
  }

  outColor = vec4(rgb, 1.0);
}
