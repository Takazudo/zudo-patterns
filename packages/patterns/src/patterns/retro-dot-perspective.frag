// =============================================================================
//   retro-dot-perspective — synthwave receding dot lattice (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_dotScroll.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). Both use
//     the same dotGlow() math and mix(bg, neon, glow).

uniform float u_gridFreq;    // lattice frequency = gridFreq * granularity
uniform float u_dotSize;     // dot size multiplier
uniform float u_dotScroll;   // already-resolved forward scroll (no time math)
// Structural sliders (seedRandomize:false, not modulatable). Defaults
// (0.5 / 0.35 / 0.22) reproduce the old constants.
uniform float u_horizonFrac;
uniform float u_depthC;
uniform float u_dotRadius;

float cellDist(float v) {
  return abs(v - floor(v + 0.5));
}

float dotGlow(vec2 frag, float horizonY, float gridFreq, float dotSize, float scroll, float depthC, float dotRadius) {
  if (frag.y <= horizonY) return 0.0;
  float centerX = u_resolution.x * 0.5;
  float depth = depthC / ((frag.y - horizonY) / u_resolution.x);
  float worldX = (frag.x - centerX) / u_resolution.x * depth * gridFreq;
  float worldZ = depth * gridFreq + scroll;
  float du = cellDist(worldX);
  float dv = cellDist(worldZ);
  float d = sqrt(du * du + dv * dv);
  float radius = dotRadius * dotSize * (1.0 / (1.0 + depth * 0.5));
  float glow = smoothstep(radius, radius * 0.4, d);
  float fog = smoothstep(0.0, 1.2, 1.0 / (1.0 + depth * 0.6));
  return glow * fog;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float horizonY = floor(u_resolution.y * u_horizonFrac + 0.5);

  float glow = dotGlow(fragCoord, horizonY, u_gridFreq, u_dotSize, u_dotScroll, u_depthC, u_dotRadius);

  // Hue blend by vertical position (near viewer → palette[1], horizon → palette[6]).
  float t = u_resolution.y > 1.0 ? fragCoord.y / (u_resolution.y - 1.0) : 0.0;
  vec3 bg = paletteRGB(0);
  vec3 neon = mix(paletteRGB(6), paletteRGB(1), t);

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
