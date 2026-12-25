// =============================================================================
//   tomoe-swirl — Mitsudomoe (三つ巴) three-comma swirl, rotating (animated)
//   Batch D: Geometric Wagara (pgen#3031)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_swirl (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   tomoe field, same hard floor() bucketing, no mix() in the static branch.

// Rotation phase of the tomoe disc (host-resolved). Neutral 0 = static.
uniform float u_swirl;
// Tile size in px (cellSize / granularity folded host-side).
uniform float u_cell;

const float TS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float cell = max(u_cell, 1.0);
  // Local coordinate inside the current tile, centered.
  float lx = mod(mod(fragCoord.x, cell) + cell, cell) / cell - 0.5;
  float ly = mod(mod(fragCoord.y, cell) + cell, cell) / cell - 0.5;
  float r = sqrt(lx * lx + ly * ly);

  float rot = u_swirl * TS_TWO_PI;
  float ang = atan(ly, lx) + rot;
  float spiral = ang * 3.0 + r * TS_TWO_PI * 2.0;
  float sectorF = floor(spiral / TS_TWO_PI);

  float armCount = float(PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    if (r > 0.5) {
      rgb = paletteRGB(0);
    } else {
      int bucket = int(mod(mod(sectorF, armCount) + armCount, armCount)) + 1;
      bucket = clamp(bucket, 1, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    }
  } else {
    // Animated branch — smooth mix between adjacent comma arms.
    if (r > 0.5) {
      rgb = paletteRGB(0);
    } else {
      int i0 = int(mod(mod(sectorF, armCount) + armCount, armCount)) + 1;
      int i1 = int(mod(mod(sectorF + 1.0, armCount) + armCount, armCount)) + 1;
      i0 = clamp(i0, 1, PALETTE_SIZE - 1);
      i1 = clamp(i1, 1, PALETTE_SIZE - 1);
      rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(spiral / TS_TWO_PI));
    }
  }

  outColor = vec4(rgb, 1.0);
}
