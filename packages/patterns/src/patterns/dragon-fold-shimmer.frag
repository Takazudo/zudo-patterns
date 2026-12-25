// =============================================================================
//   dragon-fold-shimmer — iterated dragon-style fold field (animated)
//   Fractals & L-Systems +8 animated (epic pgen#2957, sub pgen#2973), batch basic-162
// =============================================================================
//
//   NO TIME MATH — motion comes from host-resolved u_shimmerPhase. When
//   u_modActive == 0.0 the GPU output byte-matches CPU generate(): same
//   45°-rotate-and-fold iteration, same hard floor() bucketing.

uniform float u_shimmerPhase;  // host-resolved phase offset (neutral 0)
uniform float u_foldScale;     // base spatial scale = foldBase * granularity
uniform float u_folds;         // number of dragon folds
uniform float u_shimmerGain;   // band-density gain

const float DFS_SQRT2 = 1.41421356237309504880;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;
  p *= u_foldScale;

  // Dragon-curve generator: each step is a √2 scale + 45° rotation + abs fold.
  int folds = int(u_folds);
  vec2 q = p;
  float acc = 0.0;
  for (int i = 0; i < 14; i++) {
    if (i >= folds) break;
    // 45° rotation
    vec2 rq = vec2(q.x - q.y, q.x + q.y) * (DFS_SQRT2 * 0.5);
    rq *= DFS_SQRT2;
    rq.x = abs(rq.x) - 0.5;
    q = rq;
    acc += abs(q.y);
  }

  float band = acc * u_shimmerGain + u_shimmerPhase;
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
