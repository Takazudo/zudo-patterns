// =============================================================================
//   retro-grid-floor — synthwave neon perspective floor grid (animated)
//   GLSL Animated Patterns epic pgen#2522, batch 31 (synthwave perspective), sub pgen#2640
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_gridScroll.
//     The host runs resolveModulatedParams BEFORE buildUniforms, so u_gridScroll
//     already holds the per-frame value.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match the CPU generate()
//     output. Both paths use the same floorGlow() math and mix(bg, neon, glow).
//     The modulated branch may additionally sharpen the glow.

uniform float u_gridFreq;    // grid frequency = gridFreq * granularity
uniform float u_lineWidth;   // line glow half-width (fraction of a grid period)
uniform float u_gridScroll;  // already-resolved forward scroll (no time math)
// Structural sliders (seedRandomize:false, not modulatable). Threaded
// identically to generate(). Defaults (0.5 / 0.35) reproduce the old constants.
uniform float u_horizonFrac; // horizon position as fraction of canvas height
uniform float u_depthC;      // perspective depth constant

float lineDist(float v) {
  return abs(v - floor(v + 0.5));
}

// Floor-grid glow + depth at fragCoord (origin top-left, y downwards to match CPU).
// Returns vec2(glow, depth). glow 0 above the horizon.
vec2 floorGlow(vec2 frag, float horizonY, float gridFreq, float lineHalf, float scroll, float depthC) {
  if (frag.y <= horizonY) return vec2(0.0, 0.0);
  float centerX = u_resolution.x * 0.5;
  float depth = depthC / ((frag.y - horizonY) / u_resolution.x);
  float worldX = (frag.x - centerX) / u_resolution.x * depth * gridFreq;
  float worldZ = depth * gridFreq + scroll;
  float dx = lineDist(worldX);
  float dz = lineDist(worldZ);
  float glowX = smoothstep(lineHalf, 0.0, dx);
  float glowZ = smoothstep(lineHalf, 0.0, dz);
  float glow = max(glowX, glowZ);
  float fog = smoothstep(0.0, 1.2, 1.0 / (1.0 + depth * 0.6));
  glow *= fog;
  return vec2(glow, depth);
}

void main() {
  // patternFragCoord() returns pixel-space coords AFTER the pattern transform.
  // CPU generate() measures y from the TOP; v_uv origin is bottom-left, but
  // patternFragCoord() returns top-left pixel coords matching the CPU loop.
  vec2 fragCoord = patternFragCoord();

  float horizonY = floor(u_resolution.y * u_horizonFrac + 0.5);
  vec2 gd = floorGlow(fragCoord, horizonY, u_gridFreq, u_lineWidth, u_gridScroll, u_depthC);
  float glow = gd.x;

  // Neon hue gradient by vertical position (mirrors CPU per-row blend).
  float t = u_resolution.y > 1.0 ? fragCoord.y / (u_resolution.y - 1.0) : 0.0;
  vec3 bg = paletteRGB(0);
  vec3 neon = mix(paletteRGB(1), paletteRGB(4), t);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — byte-match CPU generate() exactly.
    rgb = mix(bg, neon, glow);
  } else {
    // Animated branch — sharpen the glow slightly for a punchier scroll.
    float g2 = clamp(glow * 1.15, 0.0, 1.0);
    rgb = mix(bg, neon, g2);
  }

  outColor = vec4(rgb, 1.0);
}
