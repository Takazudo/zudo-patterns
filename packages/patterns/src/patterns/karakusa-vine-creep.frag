// =============================================================================
//   karakusa-vine-creep — Japanese arabesque (karakusa) interlocking vine
//   scroll with a creeping travel (animated)
//   Cultural Patterns +20, Wave 5 — japanese-manga batch-178 (pgen#2991)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_creep (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same vine
//   field, same hard floor() bucketing, no mix() in the static branch.

// Vine scroll phase added to both lattice axes (host-resolved).
uniform float u_creep;
// Vine cell scale in px (cellSize / granularity folded host-side).
uniform float u_vineScale;
// Curl amplitude of the interlocking vine sinusoids.
uniform float u_curl;
// Palette band density along the vine.
uniform float u_bands;

const float KV_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float vs = max(u_vineScale, 1.0);
  float u = fragCoord.x / vs;
  float v = fragCoord.y / vs;

  // Interlocking sinusoidal vine field — two phase-shifted scrolls.
  float vine = sin((u + u_creep) * KV_TWO_PI) * u_curl + cos((v - u_creep) * KV_TWO_PI) * u_curl;
  float band = vine + (u + v);
  float bucketF = floor(band * u_bands);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band * u_bands));
  }

  outColor = vec4(rgb, 1.0);
}
