// =============================================================================
//   kuginuki-shift — Kuginuki (釘抜) nail-puller crest, concentric square frames,
//   phase-shifting (animated)
//   Batch D: Geometric Wagara (pgen#3031)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_shift (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   nested-frame field, same hard floor() bucketing, no mix() in the static branch.

// Palette roll phase across the frames (host-resolved). Neutral 0 = static.
uniform float u_shift;
// Cell size in px (cellSize / granularity folded host-side).
uniform float u_cell;
// Number of nested frames per cell.
uniform float u_frames;

void main() {
  vec2 fragCoord = patternFragCoord();

  float cell = max(u_cell, 1.0);
  float frames = max(floor(u_frames + 0.5), 1.0);
  float lx = mod(mod(fragCoord.x, cell) + cell, cell) / cell - 0.5;
  float ly = mod(mod(fragCoord.y, cell) + cell, cell) / cell - 0.5;
  // Chebyshev distance → which nested square frame.
  float cheb = max(abs(lx), abs(ly));
  float frame = floor(cheb * frames * 2.0);

  float armCount = float(PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard floor() roll, must match CPU generate() exactly.
    float roll = floor(u_shift * armCount);
    float armRaw = frame + roll;
    int bucket = int(mod(mod(armRaw, armCount) + armCount, armCount)) + 1;
    bucket = clamp(bucket, 1, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent frame palette buckets.
    float armRaw = frame + u_shift * armCount;
    float baseF = floor(armRaw);
    int i0 = int(mod(mod(baseF, armCount) + armCount, armCount)) + 1;
    int i1 = int(mod(mod(baseF + 1.0, armCount) + armCount, armCount)) + 1;
    i0 = clamp(i0, 1, PALETTE_SIZE - 1);
    i1 = clamp(i1, 1, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(armRaw));
  }

  outColor = vec4(rgb, 1.0);
}
