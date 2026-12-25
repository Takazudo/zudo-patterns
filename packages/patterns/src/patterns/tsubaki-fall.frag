// =============================================================================
//   tsubaki-fall — Japanese camellia (tsubaki 椿) round blossoms drifting down
//   with a slow spin (animated)
//   Cultural Patterns — japanese-manga Batch A: Blossoms & Flowers (pgen#3028)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_fall (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   blossom field, same hard floor() bucketing, no mix() in the static branch.

// Fall phase: drifts the whole blossom field downward AND spins each blossom's
// petals (host-resolved). Camellias drop whole, so the bloom keeps its shape as
// it falls.
uniform float u_fall;
// Blossom cell size in px (cellSize / granularity folded host-side).
uniform float u_cell;
// Round petal lobe count per camellia.
uniform float u_petals;

const float TF_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float cs = max(u_cell, 1.0);
  // Drift the field downward as it falls (subtract → content moves down-screen).
  float fy = fragCoord.y + u_fall * cs;
  // Tile into a square blossom grid; local coords centered in cell.
  float cx = fragCoord.x / cs - floor(fragCoord.x / cs) - 0.5;
  float cy = fy / cs - floor(fy / cs) - 0.5;

  float r = length(vec2(cx, cy));
  // Slow spin: rotate the petal angle as the blossom falls.
  float angle = atan(cy, cx) + u_fall;
  // Round camellia: a low-amplitude lobing keeps the blossom mostly circular.
  float petalR = r * (1.0 + 0.22 * cos(angle * u_petals));
  float bandRaw = floor(petalR * 12.0);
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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(petalR * 12.0));
  }

  outColor = vec4(rgb, 1.0);
}
