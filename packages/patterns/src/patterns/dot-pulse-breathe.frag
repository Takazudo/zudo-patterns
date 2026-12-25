// =============================================================================
//   dot-pulse-breathe — grid dots whose radius pulses in a wave (animated)
//   Dots & Spots family, animated batch basic-143 (pgen#2940)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) are
//   prepended — DO NOT redeclare. `transform` provides patternFragCoord().
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_pulsePhase.
//
//   CPU/GPU PARITY: regular lattice (no hash) + same pulse math. The
//   u_modActive == 0.0 static branch evaluates at pulsePhase=0.
//
//   Uniform list MUST match buildUniforms() in dot-pulse-breathe.ts 1:1.

uniform float u_gridDim;     // dots per shorter side = round(BASE * granularity)
uniform float u_baseRadius;  // mean dot radius as fraction of cell
uniform float u_pulseAmount; // pulse amplitude as fraction of base radius
uniform float u_waveCount;   // diagonal wavelengths across the grid
uniform float u_pulsePhase;  // host-resolved pulse phase, neutral = 0

const float DPB_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);

  float cell = minDim / u_gridDim;

  vec2 cellIdx = floor(fragCoord / cell);
  vec2 dotPos = (cellIdx + 0.5) * cell;
  vec2 d = fragCoord - dotPos;
  float distNorm = length(d) / cell;

  float diag = (cellIdx.x + cellIdx.y) / u_gridDim;

  float wave;
  if (u_modActive == 0.0) {
    // Static branch — pulsePhase=0 (matches CPU static frame).
    wave = cos(diag * u_waveCount * DPB_TWO_PI);
  } else {
    wave = cos(u_pulsePhase + diag * u_waveCount * DPB_TWO_PI);
  }
  float radius = u_baseRadius * (1.0 + u_pulseAmount * wave);

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (distNorm < radius) {
    float t = distNorm / max(radius, 1e-4);
    int ci = int(mod(cellIdx.x * 5.0 + cellIdx.y * 11.0, float(PALETTE_SIZE - 1))) + 1;
    ci = clamp(ci, 1, PALETTE_SIZE - 1);
    vec3 fg = paletteRGB(ci);
    float disc = 1.0 - t * t;
    rgb = mix(bg, fg, disc);
  }

  outColor = vec4(rgb, 1.0);
}
