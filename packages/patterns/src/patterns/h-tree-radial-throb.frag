// =============================================================================
//   h-tree-radial-throb — recursive H-tree grid field (animated)
//   Fractals & L-Systems +8 animated (epic pgen#2957, sub pgen#2973), batch basic-162
// =============================================================================
//
//   NO TIME MATH — motion comes from host-resolved u_throbPhase (added to a
//   radial term). When u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same nested H-grid distance, same hard floor() bucketing.

uniform float u_throbPhase;    // host-resolved radial phase offset (neutral 0)
uniform float u_treeScale;     // base spatial scale = treeBase * granularity
uniform float u_orders;        // H-tree recursion orders
uniform float u_throbGain;     // band-density gain

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;
  vec2 g = p * u_treeScale;

  // H-tree: at each order the H halves and the long axis alternates. Model the
  // nearest-limb distance as a min of axis-aligned bar distances at shrinking
  // scales, alternating which axis carries the cross-bar.
  int orders = int(u_orders);
  float dist = 1e9;
  float step = 1.0;
  for (int i = 0; i < 12; i++) {
    if (i >= orders) break;
    vec2 cell = abs(fract(g / step) - 0.5) * step;
    // Alternate the carrying axis per order (the H rotates 90° each level).
    float bar = (mod(float(i), 2.0) < 1.0) ? cell.y : cell.x;
    dist = min(dist, bar);
    step *= 0.5;
  }

  float radial = length(p);
  float band = dist * u_throbGain * 8.0 + radial * 4.0 + u_throbPhase;
  float bucketF = floor(band);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
