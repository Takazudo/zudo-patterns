// =============================================================================
//   kiku-bloom — Japanese chrysanthemum (kiku 菊) radial-petal medallions with a
//   breathing bloom pulse (animated)
//   Cultural Patterns — japanese-manga Batch A: Blossoms & Flowers (pgen#3028)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_bloom (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   chrysanthemum field, same hard floor() bucketing, no mix() in the static
//   branch.

// Bloom-pulse phase: breathes the petal rings in/out (host-resolved).
uniform float u_bloom;
// Chrysanthemum cell size in px (cellSize / granularity folded host-side).
uniform float u_cell;
// Radial petal (ray) count per chrysanthemum.
uniform float u_petals;
// Concentric ring density of each chrysanthemum.
uniform float u_rings;

const float KB_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float cs = max(u_cell, 1.0);
  // Tile into a square chrysanthemum grid; local coords centered in cell.
  float cx = fragCoord.x / cs - floor(fragCoord.x / cs) - 0.5;
  float cy = fragCoord.y / cs - floor(fragCoord.y / cs) - 0.5;

  float r = length(vec2(cx, cy));
  float angle = atan(cy, cx);

  // Bloom pulse: a cosine of u_bloom expands/contracts the effective radius,
  // making the densely-packed petals breathe outward and back.
  float pulse = 1.0 + 0.35 * cos(u_bloom);
  // Radial petals: many thin rays. Bands count petal sectors crossed.
  float petalBand = (angle / KB_TWO_PI + 0.5) * u_petals;
  // Concentric rings scaled by the breathing pulse.
  float ringBand = r * u_rings * 2.0 * pulse;
  float bandRaw = floor(petalBand) + floor(ringBand);
  float bucketF = floor(bandRaw);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(bandRaw));
  }

  outColor = vec4(rgb, 1.0);
}
