// =============================================================================
//   botan-unfurl — Japanese peony (botan 牡丹) layered petals with a slow unfurl
//   rotation (animated)
//   Cultural Patterns — japanese-manga Batch A: Blossoms & Flowers (pgen#3028)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by assemble.ts — DO NOT redeclare. patternFragCoord() comes from
//   the transform chunk. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_unfurl (neutral 0 =
//   static). CPU/GPU PARITY: u_modActive == 0.0 must byte-match CPU generate() —
//   same layered-petal field, same hard floor() bucketing, no mix() in the
//   static branch.

// Unfurl phase: rotates each petal layer by an amount growing with radius, so
// inner and outer layers twist apart as the bloom unfurls (host-resolved).
uniform float u_unfurl;
// Peony cell size in px (cellSize / granularity folded host-side).
uniform float u_cell;
// Petal lobes per layer.
uniform float u_lobes;
// Concentric petal-layer count.
uniform float u_layers;

const float BU_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float cs = max(u_cell, 1.0);
  // Tile into a square peony grid; local coords centered in cell.
  float cx = fragCoord.x / cs - floor(fragCoord.x / cs) - 0.5;
  float cy = fragCoord.y / cs - floor(fragCoord.y / cs) - 0.5;

  float r = length(vec2(cx, cy));
  float angle = atan(cy, cx);

  // Which concentric petal layer this pixel falls in.
  float layer = floor(r * u_layers * 2.0);
  // Unfurl: rotate each layer by a radius-dependent twist. Outer layers lead,
  // inner layers lag — the bloom slowly opens.
  float twist = u_unfurl * (layer + 1.0) * 0.25;
  float a = angle + twist;
  // Lobed petals within the layer.
  float lobeIdx = floor((a / BU_TWO_PI + 0.5) * u_lobes);
  float bandRaw = layer + lobeIdx;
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
