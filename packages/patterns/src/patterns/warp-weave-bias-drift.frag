// =============================================================================
//   warp-weave-bias-drift — bias twill weave drifting sideways (animated)
//   Checks & Plaids family, batch basic-145 (epic pgen#2934)
// =============================================================================
//
//   Lib chunks prepended by loader — DO NOT redeclare. patternFragCoord() from
//   transform. NO TIME MATH — motion comes from host-resolved u_driftPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same centered normalization, same bias shear
//   (col + row*bias), same hard floor() bucketing.
//
//   Uniform list MUST match buildUniforms() return order.

uniform float u_waleScale;   // wales * granularity
uniform float u_bias;        // bias shear strength (whole warp steps per weft row)
uniform float u_driftPhase;  // host-resolved warp drift offset (neutral = 0)

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float row = floor(p.y * u_waleScale);
  float col = floor(p.x * u_waleScale + u_driftPhase);

  float bandF = col + row * u_bias;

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(u_driftPhase));
  }

  outColor = vec4(rgb, 1.0);
}
