// =============================================================================
//   halo-throb-glow — soft radial halo throbbing in glow radius (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_throbPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same radius normalization, same falloff, same
//   hard floor() glow-level quantization.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   halo-throb-glow.ts). Uniform list MUST match buildUniforms()'s return.

// Falloff steepness folded with granularity (= falloff * granularity).
uniform float u_falloffK;

// Already-modulated throb offset (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at throbPhase=0.
uniform float u_throbPhase;

// Number of discrete glow rings the halo is quantized into.
uniform float u_glowLevels;

// Foreground glow color index (1..7).
uniform float u_glowColor;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float halfEdge = shortEdge * 0.5;
  vec2 p = fragCoord - u_resolution * 0.5;

  float r = length(p) / halfEdge;

  float glowRaw = 1.0 / (1.0 + r * r * u_falloffK) + u_throbPhase;
  float glow = clamp(glowRaw, 0.0, 1.0);

  vec3 bg = paletteRGB(0);
  int ci = clamp(int(floor(u_glowColor)), 1, PALETTE_SIZE - 1);
  vec3 fg = paletteRGB(ci);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard glow-level quantization, must match CPU generate().
    float level = min(u_glowLevels - 1.0, floor(glow * u_glowLevels));
    float t = (level + 1.0) / u_glowLevels;
    rgb = mix(bg, fg, t);
  } else {
    // Animated branch — continuous glow for a smoother throb.
    rgb = mix(bg, fg, glow);
  }

  outColor = vec4(rgb, 1.0);
}
