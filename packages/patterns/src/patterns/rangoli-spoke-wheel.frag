// =============================================================================
//   rangoli-spoke-wheel — radial rangoli spoke wheel spinning color (animated)
//   indian-sea family, batch basic-184 (pgen#2997)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_spinPhase.
//   The host runs resolveModulatedParams BEFORE buildUniforms, so u_spinPhase
//   already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same polar mapping, same hard floor() bucket,
//   no mix() in the static branch.

uniform float u_spokes;      // BASE_SPOKES * granularity
uniform float u_spinPhase;   // host-resolved angular spin phase (neutral 0)
uniform float u_spokeGap;    // spoke gap fraction of angular cell
uniform float u_hubRadius;   // empty center disc radius (short-edge units)
uniform float u_colorRate;   // palette bands per spoke

const float RSW_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float radius = length(p);
  float angle = atan(p.y, p.x);

  float ang01 = angle / RSW_TWO_PI + 0.5;
  float spokeF = ang01 * u_spokes;
  float spokeIdx = floor(spokeF);
  float spokeFrac = spokeF - spokeIdx;

  vec3 rgb;
  bool inSpoke = radius > u_hubRadius &&
    spokeFrac >= u_spokeGap * 0.5 &&
    spokeFrac <= 1.0 - u_spokeGap * 0.5;

  if (inSpoke) {
    float bandF = floor(spokeIdx * u_colorRate + u_spinPhase);
    if (u_modActive == 0.0) {
      int bucket = int(mod(bandF, float(PALETTE_SIZE)));
      bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
      rgb = paletteRGB(bucket);
    } else {
      int i0 = int(mod(bandF, float(PALETTE_SIZE)));
      int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
      i0 = clamp(i0, 0, PALETTE_SIZE - 1);
      i1 = clamp(i1, 0, PALETTE_SIZE - 1);
      rgb = mix(paletteRGB(i0), paletteRGB(i1),
                fract(spokeIdx * u_colorRate + u_spinPhase));
    }
  } else {
    rgb = paletteRGB(0);
  }

  outColor = vec4(rgb, 1.0);
}
