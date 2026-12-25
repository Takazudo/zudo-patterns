// =============================================================================
//   tokusa-sway — Tokusa (木賊) horsetail-reed vertical stripes, swaying (animated)
//   Batch D: Geometric Wagara (pgen#3031)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_sway (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   reed field, same hard floor() bucketing, no mix() in the static branch.

// Side-to-side sway phase (host-resolved). Neutral 0 = static.
uniform float u_sway;
// Reed spacing in px (cellSize / granularity folded host-side).
uniform float u_spacing;
// Bend amplitude of the reeds.
uniform float u_bend;

const float TK_PI = 3.14159265358979323846;

void main() {
  vec2 fragCoord = patternFragCoord();

  float sp = max(u_spacing, 1.0);
  // Vertical position 0..1 — bend grows toward the top of each reed.
  float t = fragCoord.y / u_resolution.y;
  float offset = u_bend * sp * u_sway * sin(t * TK_PI) * 0.5;

  float band = (fragCoord.x + offset) / sp;
  float bucketF = floor(band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent reed bands.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
