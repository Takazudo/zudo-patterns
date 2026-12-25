// =============================================================================
//   ikat-blur-march — vertical ikat warp bands marching color sideways (animated)
//   Cultural Patterns family indian-sea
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_marchPhase.
//   The host runs resolveModulatedParams BEFORE buildUniforms, so u_marchPhase
//   already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same feather displacement, same hard floor()
//   bucket, no mix() in the static branch. The feather is a plain sin()-based
//   displacement (NOT noise), identical to the CPU path.

uniform float u_bands;          // BASE_BANDS * granularity
uniform float u_marchPhase;     // host-resolved horizontal march phase (neutral 0)
uniform float u_featherAmp;     // sinusoidal edge displacement amplitude (band units)
uniform float u_bandSharpness;  // band boundary crispness (animated blend only)
uniform float u_colorRate;      // palette bands per warp column

const float IBM_TWO_PI = 6.28318530717958647692;
const float IBM_FEATHER_FREQ = 3.0;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 uv = (fragCoord / shortEdge) * u_bands;

  // Deterministic sinusoidal feather displacement — identical to CPU generate().
  float feather = u_featherAmp * sin(uv.y * IBM_FEATHER_FREQ * IBM_TWO_PI);
  float warpX = uv.x + feather;
  float colIdx = floor(warpX);

  float bandF = floor(colIdx * u_colorRate + u_marchPhase);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    // Sharpen the column boundary by bandSharpness when animating.
    float t = fract(colIdx * u_colorRate + u_marchPhase);
    float edge = clamp((t - 0.5) * u_bandSharpness + 0.5, 0.0, 1.0);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), edge);
  }

  outColor = vec4(rgb, 1.0);
}
