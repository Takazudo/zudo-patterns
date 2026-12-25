// =============================================================================
//   ring-shimmer-twinkle — concentric rings twinkling in brightness (animated)
//   Basics Wave 1 — circles-rings batch basic-149 (epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by the loader — DO NOT redeclare. patternFragCoord() comes from
//   the `transform` chunk.
//
//   Standard uniforms available: u_resolution, u_seed, u_palette[24], v_uv,
//   outColor, u_modActive. u_timeSec exists but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_shimmerPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same radius normalization, same hard floor()
//   ring bucketing, same per-ring sine shimmer, same hard floor() level quantize.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   ring-shimmer-twinkle.ts). Uniform list MUST match buildUniforms()'s return.

// Concentric ring band count across the short half-edge (= ringCount * granularity).
uniform float u_ringScale;

// Already-modulated shimmer wave phase in turns (resolveModulatedParams ran
// host-side). Neutral = 0 → static output matching CPU generate() at shimmerPhase=0.
uniform float u_shimmerPhase;

// Discrete brightness levels each ring's shimmer is quantized into.
uniform float u_twinkleLevels;

// Per-ring phase stagger (turns of wave offset between adjacent rings).
uniform float u_ringStagger;

const float RST_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float halfEdge = shortEdge * 0.5;
  vec2 p = fragCoord - u_resolution * 0.5;

  float r = length(p) / halfEdge;

  // Which ring band this pixel belongs to (hard floor — byte-stable).
  float ringRaw = floor(r * u_ringScale);
  int bucket = int(mod(ringRaw, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  // Per-ring shimmer wave: phase staggered by ring index, advanced by phase.
  float wave = sin((u_shimmerPhase + ringRaw * u_ringStagger) * RST_TWO_PI);
  float bright = wave * 0.5 + 0.5;

  vec3 bg = paletteRGB(0);
  vec3 fg = paletteRGB(bucket);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard level quantization, must match CPU generate() exactly.
    float level = min(u_twinkleLevels - 1.0, floor(bright * u_twinkleLevels));
    float t = (level + 1.0) / u_twinkleLevels;
    rgb = mix(bg, fg, t);
  } else {
    // Animated branch — continuous brightness for a smoother twinkle.
    rgb = mix(bg, fg, bright);
  }

  outColor = vec4(rgb, 1.0);
}
