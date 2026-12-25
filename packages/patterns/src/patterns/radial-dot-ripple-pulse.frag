// =============================================================================
//   radial-dot-ripple-pulse — grid dots pulsing in concentric rings (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_ripplePhase.
//
//   CPU/GPU PARITY: regular lattice (no hash). The u_modActive == 0.0 static
//   branch evaluates at ripplePhase=0, matching the CPU generate() frame.
//
//   Uniform list MUST match buildUniforms() in radial-dot-ripple-pulse.ts 1:1.

uniform float u_gridDim;     // dots per shorter side = round(BASE * granularity)
uniform float u_baseRadius;  // mean dot radius as fraction of cell
uniform float u_pulseAmount; // pulse amplitude as fraction of base radius
uniform float u_ringFreq;    // ring count from center to corner
uniform float u_ripplePhase; // host-resolved ripple phase, neutral = 0

const float RDR_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);

  float cell = minDim / u_gridDim;

  vec2 cellIdx = floor(fragCoord / cell);
  vec2 dotPos = (cellIdx + 0.5) * cell;
  vec2 d = fragCoord - dotPos;
  float distNorm = length(d) / cell;

  // Radial distance of this dot's center from canvas center, normalized.
  vec2 center = u_resolution * 0.5;
  float rDist = length(dotPos - center) / minDim;

  float wave;
  if (u_modActive == 0.0) {
    // Static branch — ripplePhase=0 (matches CPU static frame).
    wave = cos(rDist * u_ringFreq * RDR_TWO_PI);
  } else {
    wave = cos(u_ripplePhase + rDist * u_ringFreq * RDR_TWO_PI);
  }
  float radius = u_baseRadius * (1.0 + u_pulseAmount * wave);

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (distNorm < radius) {
    float t = distNorm / max(radius, 1e-4);
    int ci = int(mod(cellIdx.x * 3.0 + cellIdx.y * 7.0, float(PALETTE_SIZE - 1))) + 1;
    ci = clamp(ci, 1, PALETTE_SIZE - 1);
    vec3 fg = paletteRGB(ci);
    float disc = 1.0 - t * t;
    rgb = mix(bg, fg, disc);
  }

  outColor = vec4(rgb, 1.0);
}
