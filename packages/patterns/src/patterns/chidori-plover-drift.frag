// =============================================================================
//   chidori-plover-drift — Japanese plover (chidori) chevron flock with a
//   lateral drift (animated)
//   Cultural Patterns +20, Wave 5 — japanese-manga batch-178 (pgen#2991)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_drift (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   chevron field, same hard floor() bucketing, no mix() in the static branch.

// Lateral drift phase added to the column coordinate (host-resolved).
uniform float u_drift;
// Bird cell size in px (cellSize / granularity folded host-side).
uniform float u_birdSize;
// Row-dependent flock shear.
uniform float u_shear;
// Palette-index stride between adjacent flock rows.
uniform float u_rowStride;

void main() {
  vec2 fragCoord = patternFragCoord();

  float bs = max(u_birdSize, 1.0);
  float row = floor(fragCoord.y / bs);
  // Lateral drift plus a row-dependent shear → flocking diagonal.
  float xshift = u_drift + row * u_shear;
  float xoff = fragCoord.x / bs + xshift + mod(row, 2.0) * 0.5;
  float col = floor(xoff);

  float lx = xoff - col - 0.5;
  float ly = fragCoord.y / bs - row;
  // Chevron body: a downward V shape.
  float wing = step(abs(lx) * 2.0, ly);

  float bandRaw = row * u_rowStride + col + wing;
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
