// =============================================================================
//   ryusui-stream-flow — Japanese flowing-water (ryūsui) parallel stream lines
//   with a downstream flow (animated)
//   Cultural Patterns +20, Wave 5 — japanese-manga batch-178 (pgen#2991)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_flow (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   stream field, same hard floor() bucketing, no mix() in the static branch.

// Downstream flow phase added to the meander wave (host-resolved).
uniform float u_flow;
// Stream spacing in px (cellSize / granularity folded host-side).
uniform float u_spacing;
// Meander amplitude of the sinuous current lines.
uniform float u_meander;
// Horizontal wave frequency of the meander.
uniform float u_waves;

const float RS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float sp = max(u_spacing, 1.0);
  float u = fragCoord.x / sp;
  float v = fragCoord.y / sp;

  // Sinuous current: vertical band coordinate meanders with horizontal pos and
  // flow carries it downstream.
  float meanderWave = u_meander * sin((u * u_waves + u_flow) * RS_TWO_PI);
  float band = v + meanderWave;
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
