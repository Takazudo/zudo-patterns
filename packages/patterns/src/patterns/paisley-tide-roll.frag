// =============================================================================
//   paisley-tide-roll — rows of paisley teardrop motifs rolling color (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_rollPhase.
//   The host runs resolveModulatedParams BEFORE buildUniforms, so u_rollPhase
//   already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same teardrop motif mask, same hard floor()
//   bucket, no mix() in the static branch.

uniform float u_rows;        // BASE_ROWS * granularity
uniform float u_rollPhase;   // host-resolved horizontal roll phase (neutral 0)
uniform float u_motifSize;   // teardrop radius fraction of cell half-size
uniform float u_hookCurve;   // boteh hook curvature (cell units)
uniform float u_colorRate;   // palette bands per motif

const float PTR_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 uv = (fragCoord / shortEdge) * u_rows;

  float cxIdx = floor(uv.x);
  float cyIdx = floor(uv.y);
  float fx = uv.x - cxIdx;
  float fy = uv.y - cyIdx;

  float ny = fy - 0.5;
  float bend = u_hookCurve * sin(fy * PTR_TWO_PI * 0.5);
  float nx = fx - 0.5 - bend;
  float taper = 0.5 + 0.5 * fy;
  float dMotif = sqrt(nx * nx + ny * ny) / taper;

  vec3 rgb;
  if (dMotif <= u_motifSize * 0.5) {
    float bandF = floor((cxIdx + cyIdx) * u_colorRate + u_rollPhase);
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
                fract((cxIdx + cyIdx) * u_colorRate + u_rollPhase));
    }
  } else {
    rgb = paletteRGB(0);
  }

  outColor = vec4(rgb, 1.0);
}
