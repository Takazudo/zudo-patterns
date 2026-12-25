// =============================================================================
//   anger-spike-jitter — angry spike bubbles jittering (animated)
//   Fukidashi family, animated batch #8 (wobble emotion). Issue pgen#3234 / pgen#3226.
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord(); the
//   `hash` chunk provides hash21() (bit-exact iqint1 twin used CPU-side too).
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive (0.0/1.0 — gates the static byte-match branch).
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_jitterPhase uniform.
//
//   VISUAL:
//     A lattice of sharp-spiked anger bubbles (OPEN outlines). Each balloon's
//     center darts on a tight high-frequency Lissajous wobble — an agitated
//     jitter. u_jitterPhase scrolls the shake.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). The
//     field is seed-INDEPENDENT and the outline is a hard ink/no-ink test —
//     no mix() in the static branch — so the float32 paths agree.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   anger-spike-jitter.ts). Listed in the same order as buildUniforms() returns.

// Bubble lattice density after granularity fold (cellScale * granularity).
uniform float u_cellScale;

// Pre-granularity cell scale, for the center-anchored granularity zoom.
uniform float u_baseCellScale;

// Number of sharp spikes around each angry bubble.
uniform float u_spikes;

// Spike sharpness exponent (higher = needle-sharp).
uniform float u_sharpness;

// Outline half-width as a fraction of the radius.
uniform float u_lineWidth;

// Jitter amplitude — peak center shake as a fraction of the cell.
uniform float u_jitterAmp;

// Already-modulated jitter phase in radians (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate().
uniform float u_jitterPhase;

const float AS_TWO_PI = 6.28318530717958647692;

// Sharp-spike radius for a polar angle. Mirrors spikeRadius() in the .ts twin.
float asSpikeRadius(float angle, float spikes, float sharpness) {
  float c = abs(cos(spikes * angle * 0.5));
  float tip = pow(c, sharpness);
  return 0.7 + 0.3 * tip;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  // ── Granularity Root Point — scale about the canvas CENTER ────────────────
  // Mirrors centeredCoord() in generators/_setup.ts float-for-float.
  vec2 c = (0.5 * u_resolution) / minDim;
  vec2 wp = (uv - c) * u_cellScale + c * u_baseCellScale;

  vec2 cellId = floor(wp);

  // Per-cell random in [0,1) — bit-exact hash21 twin.
  float cellHash = hash21(cellId);
  float cellPhase = cellHash * AS_TWO_PI;

  // Tight Lissajous jitter of the cell center (integer harmonics keep the loop
  // seamless). Mirrors the CPU jx/jy.
  float jx = u_jitterAmp * sin(u_jitterPhase * 2.0 + cellPhase);
  float jy = u_jitterAmp * cos(u_jitterPhase * 3.0 + cellPhase);

  // Local coordinate within the cell, shifted by the jitter offset.
  vec2 local = ((wp - cellId) - 0.5) - vec2(jx, jy);

  float baseRadius = 0.34;
  float dist = sqrt(local.x * local.x + local.y * local.y);
  float angle = atan(local.y, local.x);

  float sr = baseRadius * asSpikeRadius(angle, u_spikes, u_sharpness);

  float d = dist - sr;
  float halfWidth = baseRadius * u_lineWidth;

  int brightIdx = int(cellHash * 7.0) + 1;
  brightIdx = clamp(brightIdx, 1, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(0);
  vec3 bright = paletteRGB(brightIdx);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard ink/no-ink test, must match CPU generate() exactly.
    bool inked = abs(d) < halfWidth;
    rgb = inked ? bright : base;
  } else {
    // Animated branch — soft outline falloff for a smoother jittering edge.
    float aa = halfWidth * 1.5;
    float edge = 1.0 - smoothstep(halfWidth - aa, halfWidth + aa, abs(d));
    rgb = mix(base, bright, clamp(edge, 0.0, 1.0));
  }

  outColor = vec4(rgb, 1.0);
}
