// =============================================================================
//   kolam-weave-pulse — interlaced Kolam loop grid pulsing color (animated)
//   Cultural Patterns +20 Wave 5, family indian-sea, batch basic-184 (pgen#2997)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_weavePhase.
//   The host runs resolveModulatedParams BEFORE buildUniforms, so u_weavePhase
//   already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same loop lattice, same hard floor() bucket,
//   no mix() in the static branch.

uniform float u_cells;        // BASE_CELLS * granularity
uniform float u_weavePhase;   // host-resolved diagonal weave phase (neutral 0)
uniform float u_threadWidth;  // thread thickness fraction of cell half-size
uniform float u_weaveSkew;    // sinusoidal warp amplitude (cell units)
uniform float u_colorRate;    // palette bands per cell

const float KWP_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 uv = (fragCoord / shortEdge) * u_cells;

  float cxIdx = floor(uv.x);
  float cyIdx = floor(uv.y);
  float fx = uv.x - cxIdx;
  float fy = uv.y - cyIdx;

  float warpX = fx - 0.5 + u_weaveSkew * sin(uv.y * KWP_TWO_PI);
  float warpY = fy - 0.5 + u_weaveSkew * sin(uv.x * KWP_TWO_PI);
  float dThread = min(abs(warpX), abs(warpY));

  vec3 rgb;
  if (dThread <= u_threadWidth) {
    float bandF = floor((cxIdx + cyIdx) * u_colorRate + u_weavePhase);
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
                fract((cxIdx + cyIdx) * u_colorRate + u_weavePhase));
    }
  } else {
    rgb = paletteRGB(0);
  }

  outColor = vec4(rgb, 1.0);
}
