// =============================================================================
//   retro-grid-room — synthwave floor + mirrored ceiling perspective grid
//   GLSL Animated Patterns epic pgen#2522, batch 31 (synthwave perspective), sub pgen#2640
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, palette, helpers2) — DO NOT redeclare. The `transform` chunk provides
//   patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_gridScroll.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). Both use
//     the same halfGlow() math and mix(bg, neon, glow).

uniform float u_gridFreq;
uniform float u_lineWidth;
uniform float u_gridScroll;
// Structural sliders (seedRandomize:false, not modulatable). Defaults
// (0.5 / 0.35) reproduce the old HORIZON_FRAC / DEPTH_C constants.
uniform float u_horizonFrac;
uniform float u_depthC;

float lineDist(float v) {
  return abs(v - floor(v + 0.5));
}

// Perspective grid glow for one half-plane given vertical distance from horizon.
float halfGlow(float x, float dist, float gridFreq, float lineHalf, float scroll, float depthC) {
  if (dist <= 0.0) return 0.0;
  float centerX = u_resolution.x * 0.5;
  float depth = depthC / (dist / u_resolution.x);
  float worldX = (x - centerX) / u_resolution.x * depth * gridFreq;
  float worldZ = depth * gridFreq + scroll;
  float glowX = smoothstep(lineHalf, 0.0, lineDist(worldX));
  float glowZ = smoothstep(lineHalf, 0.0, lineDist(worldZ));
  float glow = max(glowX, glowZ);
  float fog = smoothstep(0.0, 1.2, 1.0 / (1.0 + depth * 0.6));
  return glow * fog;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float horizonY = floor(u_resolution.y * u_horizonFrac + 0.5);
  bool onFloor = fragCoord.y > horizonY;
  float dist = onFloor ? (fragCoord.y - horizonY) : (horizonY - fragCoord.y);

  float glow = halfGlow(fragCoord.x, dist, u_gridFreq, u_lineWidth, u_gridScroll, u_depthC);

  vec3 bg = paletteRGB(0);
  vec3 neon = onFloor ? paletteRGB(1) : paletteRGB(5);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — byte-match CPU generate().
    rgb = mix(bg, neon, glow);
  } else {
    // Animated branch — punchier glow.
    rgb = mix(bg, neon, clamp(glow * 1.15, 0.0, 1.0));
  }

  outColor = vec4(rgb, 1.0);
}
