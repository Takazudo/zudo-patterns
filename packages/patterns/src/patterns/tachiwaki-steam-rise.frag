// =============================================================================
//   tachiwaki-steam-rise — Japanese rising-steam (tachiwaki) wavy columns with
//   an upward rise (animated)
//   Cultural Patterns +20, Wave 5 — japanese-manga batch-178 (pgen#2991)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_rise (neutral 0 = static).
//   CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() — same
//   bulge field, same hard floor() bucketing, no mix() in the static branch.

// Steam rise phase added to the vertical coordinate (host-resolved).
uniform float u_rise;
// Column width in px (cellSize / granularity folded host-side).
uniform float u_colWidth;
// Horizontal bulge amplitude of the wavy columns.
uniform float u_bulge;
// Palette band density along the rise axis.
uniform float u_bands;

const float TW_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float cw = max(u_colWidth, 1.0);
  float v = fragCoord.y / cw;
  // Vertical bulge wave travelling upward with rise.
  float bulgeWave = u_bulge * sin((v + u_rise) * TW_TWO_PI);
  float u = fragCoord.x / cw + bulgeWave;

  // Distance to nearest column center, folded to a band coordinate.
  float tri = abs(u - floor(u) - 0.5) * 2.0;
  float band = tri + (v + u_rise);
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
