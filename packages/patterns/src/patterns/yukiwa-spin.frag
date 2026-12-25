// =============================================================================
//   yukiwa-spin — Japanese snow-ring crest (yukiwa 雪輪) with slow spin +
//   twinkle (animated)
//   Batch F: Sky, Water & Snow — japanese-manga (pgen#3033)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_spin (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   notched-roundel field, same integer cell hash, same hard floor() bucketing,
//   no mix() in the static branch.

// Spin phase rotating the notch pattern + driving the twinkle (host-resolved).
uniform float u_spin;
// Roundel cell size in px (cellSize / granularity folded host-side).
uniform float u_cellSize;
// Number of rim notches (scallops) around each roundel.
uniform float u_notches;
// Ring radius as a fraction of the half-cell.
uniform float u_radius;

const float YS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float cs = max(u_cellSize, 1.0);

  float cellX = floor(fragCoord.x / cs);
  float cellY = floor(fragCoord.y / cs);
  float lx = (fragCoord.x / cs - cellX - 0.5) * 2.0; // -1..1 within cell
  float ly = (fragCoord.y / cs - cellY - 0.5) * 2.0;

  float dist = sqrt(lx * lx + ly * ly);
  float ang = atan(ly, lx);

  // Per-cell twinkle: integer cell hash mirrors the CPU
  //   ((cellX*73856093) ^ (cellY*19349663)) >>> 0, then % PALETTE_SIZE.
  uint hx = uint(int(cellX)) * 73856093u;
  uint hy = uint(int(cellY)) * 19349663u;
  uint cellHash = hx ^ hy;
  float twinkle = floor(u_spin * 2.0 + float(cellHash % uint(PALETTE_SIZE)));

  // Notched rim: effective radius wobbles with angle (scalloped edge), and the
  // notch pattern rotates with spin.
  float notchedR = u_radius + 0.05 * cos(u_notches * (ang + u_spin * YS_TWO_PI));

  float bucketF;
  if (dist < notchedR) {
    bucketF = twinkle + 1.0;
  } else {
    bucketF = twinkle + floor((dist - notchedR) * float(PALETTE_SIZE)) + 2.0;
  }

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets for a soft
    // shimmer as the roundel spins and twinkles.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(bucketF));
  }

  outColor = vec4(rgb, 1.0);
}
