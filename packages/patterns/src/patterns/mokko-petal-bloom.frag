// =============================================================================
//   mokko-petal-bloom — Japanese melon-flower (mokkō) lobed medallions with a
//   radial bloom (animated)
//   Cultural Patterns +20, Wave 5 — japanese-manga batch-178 (pgen#2991)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_bloom (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   medallion field, same hard floor() bucketing, no mix() in the static branch.

// Bloom phase added to the ring coordinate (host-resolved).
uniform float u_bloom;
// Medallion cell size in px (cellSize / granularity folded host-side).
uniform float u_medallion;
// Petal lobe count of the medallion outline.
uniform float u_lobes;
// Concentric ring count per medallion.
uniform float u_rings;

const float MP_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float ms = max(u_medallion, 1.0);
  // Tile into a square medallion grid; local coords centered in cell.
  float cx = fragCoord.x / ms - floor(fragCoord.x / ms) - 0.5;
  float cy = fragCoord.y / ms - floor(fragCoord.y / ms) - 0.5;

  float r = length(vec2(cx, cy));
  float angle = atan(cy, cx);

  // Lobed radius: petals bulge the medallion outline.
  float lobed = r * (1.0 + 0.25 * cos(angle * u_lobes));
  // Concentric rings pushed outward by bloom.
  float ring = floor(lobed * u_rings * 2.0 + u_bloom);
  float lobeIdx = floor((angle / MP_TWO_PI + 0.5) * u_lobes);
  float bandRaw = ring + lobeIdx;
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
