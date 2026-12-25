// =============================================================================
//   weak-voice-wobble — wavy weak-voice balloons wobbling (animated)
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
//     Motion comes entirely from the host-resolved u_wobblePhase uniform.
//
//   VISUAL:
//     A lattice of soft wavy weak-voice balloons (OPEN outlines). The perimeter
//     is a gentle sinusoidal ripple; u_wobblePhase scrolls the ripple around
//     each balloon — a trembling wobble.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). The
//     field is seed-INDEPENDENT and the outline is a hard ink/no-ink test —
//     no mix() in the static branch — so the float32 paths agree.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   weak-voice-wobble.ts). Listed in the same order as buildUniforms() returns.

// Balloon lattice density after granularity fold (cellScale * granularity).
uniform float u_cellScale;

// Pre-granularity cell scale, for the center-anchored granularity zoom.
uniform float u_baseCellScale;

// Number of gentle waves around the perimeter.
uniform float u_waves;

// Wave amplitude as a fraction of the base radius.
uniform float u_waveAmp;

// Outline half-width as a fraction of the radius.
uniform float u_lineWidth;

// Already-modulated wobble phase in radians (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate().
uniform float u_wobblePhase;

const float WV_TWO_PI = 6.28318530717958647692;

// Wavy balloon radius for a polar angle. Mirrors wavyRadius() in the .ts twin.
float wvWavyRadius(float angle, float waves, float waveAmp, float phase) {
  float ripple = sin(waves * angle + phase);
  return 1.0 + waveAmp * ripple;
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
  float cellPhase = cellHash * WV_TWO_PI;

  vec2 local = (wp - cellId) - 0.5;

  float baseRadius = 0.33;
  float dist = sqrt(local.x * local.x + local.y * local.y);
  float angle = atan(local.y, local.x);

  float phase = u_wobblePhase + cellPhase;
  float sr = baseRadius * wvWavyRadius(angle, u_waves, u_waveAmp, phase);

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
    // Animated branch — soft outline falloff for a smoother trembling edge.
    float aa = halfWidth * 1.5;
    float edge = 1.0 - smoothstep(halfWidth - aa, halfWidth + aa, abs(d));
    rgb = mix(base, bright, clamp(edge, 0.0, 1.0));
  }

  outColor = vec4(rgb, 1.0);
}
