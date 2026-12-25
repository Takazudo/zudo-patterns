// =============================================================================
//   scatter-dot-twinkle-wave — grid dots twinkling in a diagonal wave (animated)
//   Batch 277 — dots-spots +5 (animated) (pgen#3066)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) are
//   prepended — DO NOT redeclare. `transform` provides patternFragCoord().
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_twinklePhase.
//
//   CPU/GPU PARITY: regular lattice (no hash). The u_modActive == 0.0 static
//   branch evaluates at twinklePhase=0, matching the CPU generate() frame.
//
//   Uniform list MUST match buildUniforms() in scatter-dot-twinkle-wave.ts 1:1.

uniform float u_gridDim;      // dots per shorter side = round(BASE * granularity)
uniform float u_dotRadius;    // dot radius as fraction of cell
uniform float u_twinkleDepth; // brightness modulation depth (0..1)
uniform float u_waveCount;    // diagonal wavelengths of the twinkle wave
uniform float u_twinklePhase; // host-resolved twinkle phase, neutral = 0

const float SDT_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);

  float cell = minDim / u_gridDim;

  vec2 cellIdx = floor(fragCoord / cell);
  vec2 dotPos = (cellIdx + 0.5) * cell;
  vec2 d = fragCoord - dotPos;
  float distNorm = length(d) / cell;

  // Diagonal phase gradient → twinkle wave rolls across the grid.
  float diag = (cellIdx.x + cellIdx.y) / u_gridDim;

  float wave;
  if (u_modActive == 0.0) {
    // Static branch — twinklePhase=0 (matches CPU static frame).
    wave = cos(diag * u_waveCount * SDT_TWO_PI);
  } else {
    wave = cos(u_twinklePhase + diag * u_waveCount * SDT_TWO_PI);
  }
  // Brightness factor in [1 - depth, 1].
  float bright = 1.0 - u_twinkleDepth * (0.5 - 0.5 * wave);

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (distNorm < u_dotRadius) {
    int ci = int(mod(cellIdx.x * 7.0 + cellIdx.y * 3.0, float(PALETTE_SIZE - 1))) + 1;
    ci = clamp(ci, 1, PALETTE_SIZE - 1);
    vec3 fg = paletteRGB(ci);
    // Twinkle = brightness blend between bg and fg.
    rgb = mix(bg, fg, bright);
  }

  outColor = vec4(rgb, 1.0);
}
