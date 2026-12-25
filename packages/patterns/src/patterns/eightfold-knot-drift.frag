// =============================================================================
//   eightfold-knot-drift — eight-fold interlace knot bands drifting (animated)
//   Cultural Patterns +20 Wave 5, batch basic-180, sub pgen#2993 (islamic-arabesque)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//     u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but
//     MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_knotDrift. The host runs
//   resolveModulatedParams BEFORE buildUniforms, so it already holds the
//   per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel (same polar fold, same hard floor() bucket).

uniform float u_strapK;     // strapDensity * granularity
uniform float u_knotDrift;  // host-resolved drift (neutral 0)
uniform float u_knotFolds;  // angular fold count
uniform float u_weaveTwist; // radial twist of the strap

const float EKD_TWO_PI = 6.28318530717958647692;
const float EKD_RADIUS_FLOOR = 0.0025;

// Fold an angle into a triangle wave over `folds` wedges, in [0,1].
float foldAngle(float angle, float folds) {
  float w = (angle / EKD_TWO_PI + 0.5) * folds;
  float f = w - floor(w);
  return abs(f - 0.5) * 2.0;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float r = max(length(p), EKD_RADIUS_FLOOR);
  float angle = atan(p.y, p.x);

  float fold = foldAngle(angle, u_knotFolds);
  float band = r * u_strapK + fold * u_weaveTwist + u_knotDrift;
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
