// =============================================================================
//   fractal-branch-glint — recursively branching limb field (animated)
//   Fractals & L-Systems +8 animated (epic pgen#2957, sub pgen#2973), batch basic-162
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, palette, helpers2) — DO NOT redeclare. patternFragCoord() gives
//   pixel-space coords after the layer's pattern-param transform.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_glintPhase.
//   The host runs resolveModulatedParams BEFORE buildUniforms, so u_glintPhase
//   already holds the per-frame value (neutral 0 → static output).
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output byte-matches CPU
//   generate(): same recursive branch-fold metric, same hard floor() bucketing.

uniform float u_glintPhase;    // host-resolved phase offset (neutral 0)
uniform float u_branchScale;   // base spatial scale = branchBase * granularity
uniform float u_levels;        // number of recursive branch folds
uniform float u_glintGain;     // band-density gain per accumulated metric

// One branching fold: mirror into the upper-right wedge, then rotate by a fixed
// branch angle and contract. Accumulates self-similar limb detail. Mirrors the
// CPU branchFold().
vec2 branchFold(vec2 p) {
  p.x = abs(p.x);
  // Rotate by ~32° (cos/sin precomputed) — the canopy branch angle.
  float c = 0.84851580;
  float s = 0.52916950;
  vec2 r = vec2(p.x * c - p.y * s, p.x * s + p.y * c);
  // Contract toward the branch tip and shift up the limb.
  return r * 1.4 - vec2(0.0, 0.6);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;
  p *= u_branchScale;

  int levels = int(u_levels);
  float metric = 0.0;
  vec2 q = p;
  for (int i = 0; i < 12; i++) {
    if (i >= levels) break;
    q = branchFold(q);
    metric += length(q);
  }

  float band = metric * u_glintGain + u_glintPhase;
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
