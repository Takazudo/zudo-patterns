// =============================================================================
//   checker-dot-blink — checkerboard dots blinking out of phase (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_blinkPhase.
//
//   CPU/GPU PARITY: regular lattice (no hash). The u_modActive == 0.0 static
//   branch evaluates at blinkPhase=0, matching the CPU generate() frame.
//
//   Uniform list MUST match buildUniforms() in checker-dot-blink.ts 1:1.

uniform float u_gridDim;     // dots per shorter side = round(BASE * granularity)
uniform float u_baseRadius;  // mean dot radius as fraction of cell
uniform float u_blinkAmount; // blink amplitude as fraction of base radius
uniform float u_blinkPhase;  // host-resolved blink phase, neutral = 0

const float CDB_TWO_PI = 6.28318530717958647692;
const float CDB_PI = 3.14159265358979323846;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);

  float cell = minDim / u_gridDim;

  vec2 cellIdx = floor(fragCoord / cell);
  vec2 dotPos = (cellIdx + 0.5) * cell;
  vec2 d = fragCoord - dotPos;
  float distNorm = length(d) / cell;

  // Checker parity: 0 or 1. The two parities blink π out of phase.
  float parity = mod(cellIdx.x + cellIdx.y, 2.0);
  float parityPhase = parity * CDB_PI;

  float wave;
  if (u_modActive == 0.0) {
    // Static branch — blinkPhase=0 (matches CPU static frame).
    wave = cos(parityPhase);
  } else {
    wave = cos(u_blinkPhase + parityPhase);
  }
  float radius = u_baseRadius * (1.0 + u_blinkAmount * wave);

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (distNorm < radius) {
    float t = distNorm / max(radius, 1e-4);
    // Color keyed to checker parity: parity 0 → fg 1, parity 1 → fg 2.
    int ci = int(parity) + 1;
    ci = clamp(ci, 1, PALETTE_SIZE - 1);
    vec3 fg = paletteRGB(ci);
    float disc = 1.0 - t * t;
    rgb = mix(bg, fg, disc);
  }

  outColor = vec4(rgb, 1.0);
}
