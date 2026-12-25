// =============================================================================
//   trefoil-gyre-spinner — a rotating trefoil-knot rosette (animated)
//   Knots, Braids & Interlace +8 (animated), batch basic-158, epic pgen#2956
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   NO TIME MATH — motion comes from host-resolved u_trefoilGyrePhase. The host
//   runs resolveModulatedParams BEFORE buildUniforms so it already holds the
//   per-frame value. u_timeSec is available but MUST NOT be used for motion.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same polar math, same hard floor() bucketing.

uniform float u_trefoilGyrePhase; // rosette spin offset (rotation)
uniform float u_radialK;          // base radial band density * granularity
uniform float u_lobes;            // trefoil lobe count (3-fold rose)
uniform float u_lobeAmp;          // lobe displacement amplitude

const float TGS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float r = length(p);
  float angle = atan(p.y, p.x) + u_trefoilGyrePhase * TGS_TWO_PI;

  // Trefoil lobe modulation: an n-fold rose displaces the radius.
  float lobe = u_lobeAmp * sin(angle * u_lobes);
  float knot = (r + lobe) * u_radialK;

  float band = knot + angle / TGS_TWO_PI * u_lobes;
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
