// =============================================================================
//   tartan-band-slide-drift — tartan sett drifting diagonally (animated)
//   Checks & Plaids family, batch basic-145 (epic pgen#2934)
// =============================================================================
//
//   Lib chunks prepended by loader — DO NOT redeclare. patternFragCoord() from
//   transform. NO TIME MATH — motion comes from host-resolved u_slidePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same centered normalization, same sett-index
//   wrap (mod over SETT), same hard floor() bucketing.
//
//   Uniform list MUST match buildUniforms() return order.

uniform float u_stripeScale;  // stripes * granularity
uniform float u_slidePhase;   // host-resolved diagonal drift offset (neutral = 0)

const float TBS_SETT = 5.0;   // tartan sett length — must match SETT in the .ts

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float weftIdx = mod(floor(p.y * u_stripeScale + u_slidePhase), TBS_SETT);
  float warpIdx = mod(floor(p.x * u_stripeScale + u_slidePhase), TBS_SETT);

  float bandF = warpIdx + weftIdx;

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(u_slidePhase));
  }

  outColor = vec4(rgb, 1.0);
}
