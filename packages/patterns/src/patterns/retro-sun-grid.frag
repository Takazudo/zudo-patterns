// =============================================================================
//   retro-sun-grid — synthwave banded sun over a neon perspective grid (animated)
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
//     the same sunFill() + floorGlow() math and the same compositing.

uniform float u_gridFreq;
uniform float u_lineWidth;
uniform float u_gridScroll;
// Structural sliders (seedRandomize:false, not modulatable). Defaults
// (0.5 / 0.35 / 0.28 / 6.0) reproduce the old constants.
uniform float u_horizonFrac;
uniform float u_depthC;
uniform float u_sunRadiusFrac;
uniform float u_sunBands;

float lineDist(float v) {
  return abs(v - floor(v + 0.5));
}

float floorGlow(vec2 frag, float horizonY, float gridFreq, float lineHalf, float scroll, float depthC) {
  if (frag.y <= horizonY) return 0.0;
  float centerX = u_resolution.x * 0.5;
  float depth = depthC / ((frag.y - horizonY) / u_resolution.x);
  float worldX = (frag.x - centerX) / u_resolution.x * depth * gridFreq;
  float worldZ = depth * gridFreq + scroll;
  float glowX = smoothstep(lineHalf, 0.0, lineDist(worldX));
  float glowZ = smoothstep(lineHalf, 0.0, lineDist(worldZ));
  float glow = max(glowX, glowZ);
  float fog = smoothstep(0.0, 1.2, 1.0 / (1.0 + depth * 0.6));
  return glow * fog;
}

float sunFill(vec2 frag, float horizonY, float sunRadiusFrac, float sunBands) {
  if (frag.y > horizonY) return 0.0;
  float centerX = u_resolution.x * 0.5;
  float radius = u_resolution.y * sunRadiusFrac;
  float dx = frag.x - centerX;
  float dy = frag.y - horizonY;
  float dist = sqrt(dx * dx + dy * dy);
  if (dist > radius) return 0.0;
  float cover = smoothstep(radius, radius - 2.0, dist);
  float up = -dy / radius;
  float bandPos = up * sunBands;
  float gap = up < 0.55 ? (fract(bandPos) < 0.45 ? 0.0 : 1.0) : 1.0;
  return cover * gap;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float horizonY = floor(u_resolution.y * u_horizonFrac + 0.5);

  float sun = sunFill(fragCoord, horizonY, u_sunRadiusFrac, u_sunBands);
  float grid = floorGlow(fragCoord, horizonY, u_gridFreq, u_lineWidth, u_gridScroll, u_depthC);

  vec3 bg = paletteRGB(0);
  vec3 gridNeon = paletteRGB(6);
  // Sun vertical gradient (top of disc → palette[4], horizon → palette[1]).
  float tSun = horizonY > 0.0 ? clamp(fragCoord.y / horizonY, 0.0, 1.0) : 0.0;
  vec3 sunCol = mix(paletteRGB(4), paletteRGB(1), tSun);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — byte-match CPU generate().
    vec3 c = mix(bg, gridNeon, grid);
    rgb = mix(c, sunCol, sun);
  } else {
    // Animated branch — punchier grid glow (sun unchanged).
    vec3 c = mix(bg, gridNeon, clamp(grid * 1.15, 0.0, 1.0));
    rgb = mix(c, sunCol, sun);
  }

  outColor = vec4(rgb, 1.0);
}
