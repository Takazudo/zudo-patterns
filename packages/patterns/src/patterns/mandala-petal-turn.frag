// =============================================================================
//   mandala-petal-turn — radial mandala of angular petals turning color (animated)
//   indian-sea family
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, palette, helpers2) — DO NOT redeclare. The `transform` chunk provides
//   patternFragCoord() for pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_turnPhase.
//   The host runs resolveModulatedParams BEFORE buildUniforms, so u_turnPhase
//   already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same polar lattice, same hard floor() bucket,
//   no mix() in the static branch.

uniform float u_ringFreq;     // BASE_RING_FREQ * granularity
uniform float u_turnPhase;    // host-resolved turn phase (neutral 0)
uniform float u_petals;       // angular petal segment count
uniform float u_petalWidth;   // petal width fraction of cell half-size
uniform float u_colorRate;    // palette bands per ring

const float MPT_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float radius = length(p);
  float angle = atan(p.y, p.x);

  float ringF = radius * u_ringFreq;
  float ringIdx = floor(ringF);
  float ang01 = angle / MPT_TWO_PI + 0.5;
  float petalF = ang01 * u_petals;

  float petalFrac = petalF - floor(petalF) - 0.5;
  float dd = abs(petalFrac);

  vec3 rgb;
  if (dd <= u_petalWidth * 0.5) {
    float bandF = floor(ringIdx * u_colorRate + u_turnPhase);
    if (u_modActive == 0.0) {
      int bucket = int(mod(bandF, float(PALETTE_SIZE)));
      bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    } else {
      int i0 = int(mod(bandF, float(PALETTE_SIZE)));
      int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
      i0 = clamp(i0, 0, PALETTE_SIZE - 1);
      i1 = clamp(i1, 0, PALETTE_SIZE - 1);
      rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(ringIdx * u_colorRate + u_turnPhase));
    }
  } else {
    rgb = paletteRGB(0);
  }

  outColor = vec4(rgb, 1.0);
}
