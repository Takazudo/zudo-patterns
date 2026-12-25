// =============================================================================
//   inazuma-bolt-flicker — Japanese lightning (inazuma) zigzag bands with a
//   travelling brightness flicker (animated)
//   Cultural Patterns +20, Wave 5 — japanese-manga batch-178 (pgen#2991)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_flicker (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   zigzag field, same hard floor() bucketing, no mix() in the static branch.

// Bolt scroll / flash phase added to the band coordinate (host-resolved).
uniform float u_flicker;
// Bolt cell scale in px (cellSize / granularity folded host-side).
uniform float u_boltScale;
// Brightness flash amplitude (0 = flat).
uniform float u_flashAmp;
// Zigzag step count per cell.
uniform float u_steps;

const float IB_TWO_PI = 6.28318530717958647692;

// Triangle (zigzag) wave with unit period. Mirrors zigzag() in the .ts.
float zigzag(float t) {
  return abs(t - floor(t) - 0.5) * 2.0;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float bs = max(u_boltScale, 1.0);
  float u = fragCoord.x / bs;
  float v = fragCoord.y / bs;

  // Stepped zigzag: shift horizontal coord by a quantized vertical zigzag.
  float zz = zigzag(v * u_steps);
  float band = u + zz + u_flicker;
  float bucketF = floor(band);

  // Travelling brightness flash along the bolt.
  float flash = 0.5 + 0.5 * sin((u + v - u_flicker) * IB_TWO_PI);
  float bright = 1.0 - u_flashAmp + u_flashAmp * flash;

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

  outColor = vec4(rgb * bright, 1.0);
}
