// =============================================================================
//   ume-twinkle — Japanese plum blossom (ume 梅) five-petal flowers with a gentle
//   scale twinkle (animated)
//   Cultural Patterns — japanese-manga Batch A: Blossoms & Flowers (pgen#3028)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_twinkle (neutral 0 =
//   static). CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() —
//   same five-petal field, same hard floor() bucketing, no mix() in the static
//   branch.

// Twinkle phase: gently scales the petal radius up/down (host-resolved).
uniform float u_twinkle;
// Plum-blossom cell size in px (cellSize / granularity folded host-side).
uniform float u_cell;
// Petal count — plum blossoms have five (host param, kept flexible).
uniform float u_petals;

const float UT_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float cs = max(u_cell, 1.0);
  // Tile into a square blossom grid; local coords centered in cell.
  float cx = fragCoord.x / cs - floor(fragCoord.x / cs) - 0.5;
  float cy = fragCoord.y / cs - floor(fragCoord.y / cs) - 0.5;

  float r = length(vec2(cx, cy));
  float angle = atan(cy, cx);

  // Gentle twinkle: small sinusoidal scale of the blossom radius. Stays close
  // to 1.0 so the effect is a subtle shimmer, not a full bloom.
  float twk = 1.0 + 0.18 * sin(u_twinkle);
  // Five-petal rose outline: radius bulges into u_petals rounded lobes.
  float petalR = r / twk * (1.0 + 0.45 * cos(angle * u_petals));
  float bandRaw = floor(petalR * 14.0);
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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(petalR * 14.0));
  }

  outColor = vec4(rgb, 1.0);
}
