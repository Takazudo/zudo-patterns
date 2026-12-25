// =============================================================================
//   koch-edge-bloom — Koch-style folded edge field (animated)
//   Fractals & L-Systems +8 animated (epic pgen#2957, sub pgen#2973), batch basic-162
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, palette, helpers2) — DO NOT redeclare. patternFragCoord() gives
//   pixel-space coords after the layer's pattern-param transform.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_bloomPhase.
//   The host runs resolveModulatedParams BEFORE buildUniforms, so u_bloomPhase
//   already holds the per-frame value (neutral 0 → static output).
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same triangular-fold metric, same hard floor() bucketing.

uniform float u_bloomPhase;    // host-resolved phase offset (neutral 0)
uniform float u_foldScale;     // base spatial scale = foldBase * granularity
uniform float u_iterations;    // number of triangular folds
uniform float u_edgeGain;      // band-density gain per fold

const float KEB_TWO_PI = 6.28318530717958647692;

// One Koch-style fold: reflect the folded coordinate about a 60° wedge so the
// distance metric gains self-similar triangular detail. Mirrors the CPU fold().
vec2 kochFold(vec2 p) {
  // Fold into the right half, then reflect across the +60° line.
  p.x = abs(p.x);
  float c = 0.5;                 // cos(60°)
  float s = 0.86602540378443864; // sin(60°)
  float d = dot(p, vec2(c, -s));
  p -= 2.0 * min(d, 0.0) * vec2(c, -s);
  return p;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;
  p *= u_foldScale;

  int iters = int(u_iterations);
  float metric = 0.0;
  vec2 q = p;
  for (int i = 0; i < 12; i++) {
    if (i >= iters) break;
    q = kochFold(q);
    q = q * 1.5 - vec2(0.35, 0.0);
    metric += length(q);
  }

  float band = metric * u_edgeGain + u_bloomPhase;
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
