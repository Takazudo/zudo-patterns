// =============================================================================
//   kasumi-drift — Japanese mist bands (kasumi 霞) drifting horizontally
//   (animated)
//   Batch F: Sky, Water & Snow — japanese-manga (pgen#3033)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_drift (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   haze field, same hard floor() bucketing, no mix() in the static branch.

// Horizontal drift phase added to the haze sway (host-resolved).
uniform float u_drift;
// Band height in px (bandHeight / granularity folded host-side).
uniform float u_bandHeight;
// Haze sway amplitude of the stratified bands.
uniform float u_haze;
// Horizontal ripple frequency of the sway.
uniform float u_ripple;

const float KD_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float bh = max(u_bandHeight, 1.0);
  float u = fragCoord.x / bh;
  float v = fragCoord.y / bh;

  // Horizontal haze sway: the band coordinate is warped by a slow ripple along
  // x, and drift slides that ripple sideways. Flat stratified haze bars.
  float sway = u_haze * sin((u * u_ripple + u_drift) * KD_TWO_PI);
  float band = v + sway;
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
