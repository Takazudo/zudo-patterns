// =============================================================================
//   pythagoras-canopy-breathe — nested Pythagoras-square depth (animated)
//   Fractals & L-Systems +8 animated (epic pgen#2957, sub pgen#2973), batch basic-162
// =============================================================================
//
//   NO TIME MATH — motion comes from host-resolved u_breathePhase. When
//   u_modActive == 0.0 the GPU output byte-matches CPU generate(): same
//   nested-square subdivision count, same hard floor() bucketing.

uniform float u_breathePhase;  // host-resolved phase offset (neutral 0)
uniform float u_canopyScale;   // base spatial scale = canopyBase * granularity
uniform float u_branches;      // nested-square recursion count
uniform float u_canopyGain;    // band-density gain

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;
  p = p * u_canopyScale + vec2(0.5, 0.0);

  // Pythagoras-tree generator: each step rotates by 45°, scales by 1/√2, and
  // shifts up — accumulate a depth count of how deep the square nesting reaches.
  int branches = int(u_branches);
  vec2 q = p;
  float depth = 0.0;
  float c = 0.70710678118654752440; // cos/sin 45°
  for (int i = 0; i < 14; i++) {
    if (i >= branches) break;
    q.x = abs(q.x);
    vec2 rq = vec2(q.x * c - q.y * c, q.x * c + q.y * c);
    rq = rq * 1.41421356237309504880 - vec2(0.0, 0.5);
    q = rq;
    depth += smoothstep(0.0, 1.0, length(q));
  }

  float band = depth * u_canopyGain + u_breathePhase;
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
