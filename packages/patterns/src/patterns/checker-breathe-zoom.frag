// =============================================================================
//   checker-breathe-zoom — checkerboard breathing about the center (animated)
//   Batch 278 — checks-plaids +5 (animated)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare.
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//   u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but MUST
//   NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_breathePhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_breathePhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (center-anchored coord at identity scale, checker
//   parity → palette[0] / palette[1], hard floor()).

// Checker cell size in pixels = cellSize / granularity (folded host-side).
uniform float u_baseScale;
// Host-resolved breathing factor. Neutral = 0 → identity scale → static. NO time math.
uniform float u_breathePhase;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 center = u_resolution * 0.5;

  // Effective cell scale grows/shrinks with breathePhase about the center.
  float effScale = u_baseScale * (1.0 + u_breathePhase);

  float u = floor((fragCoord.x - center.x) / effScale);
  float v = floor((fragCoord.y - center.y) / effScale);
  float parity = mod(u + v, 2.0);

  vec3 c0 = paletteRGB(0);
  vec3 c1 = paletteRGB(1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard parity, must match CPU generate() exactly.
    rgb = parity < 0.5 ? c0 : c1;
  } else {
    // Animated branch — soft edges between squares so the breathing reads as a
    // smooth scale rather than hard parity flips.
    float fu = fract((fragCoord.x - center.x) / effScale);
    float fv = fract((fragCoord.y - center.y) / effScale);
    float edge = min(min(fu, 1.0 - fu), min(fv, 1.0 - fv));
    float soft = smoothstep(0.0, 0.06, edge);
    vec3 base = parity < 0.5 ? c0 : c1;
    vec3 other = parity < 0.5 ? c1 : c0;
    rgb = mix(other, base, soft);
  }

  outColor = vec4(rgb, 1.0);
}
