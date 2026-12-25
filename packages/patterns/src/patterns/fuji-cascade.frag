// =============================================================================
//   fuji-cascade — Japanese wisteria (fuji 藤) hanging flower clusters with a
//   downward sway cascade (animated)
//   Cultural Patterns — japanese-manga Batch A: Blossoms & Flowers (pgen#3028)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_cascade (neutral 0 =
//   static). CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() —
//   same hanging-cluster field, same hard floor() bucketing, no mix() in the
//   static branch.

// Cascade phase: sways columns sideways (depth grows downward) and slides the
// flower beads down the racemes (host-resolved).
uniform float u_cascade;
// Column spacing in px (cellSize / granularity folded host-side).
uniform float u_cell;
// Sway amplitude of the hanging racemes (in cell units).
uniform float u_sway;
// Vertical bead frequency along each hanging cluster.
uniform float u_beads;

const float FC_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float cs = max(u_cell, 1.0);
  // Normalised column/row coordinates.
  float col = fragCoord.x / cs;
  float row = fragCoord.y / cs;

  // Wisteria racemes hang DOWN: sway grows with depth (row), like a pendulum
  // heavier at the tip. The cascade phase swings the whole hanging cluster.
  float sway = u_sway * row * sin(u_cascade);
  float colWarp = col + sway;
  float column = floor(colWarp);
  // Beads slide downward as the cascade advances.
  float beadPhase = (row * u_beads) - u_cascade;
  float bead = floor(beadPhase);
  float bandRaw = column + bead;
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
