// =============================================================================
//   retro-road — synthwave perspective road with dashed stripes (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_roadScroll.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate(). Both use
//     the same roadGlow() math and mix(bg, neon, glow).

uniform float u_dashFreq;    // dash frequency = dashFreq * granularity
uniform float u_dashDuty;    // lit fraction of each dash period
uniform float u_roadScroll;  // already-resolved forward scroll (no time math)
// Structural sliders (seedRandomize:false, not modulatable). Defaults
// (0.5 / 0.35 / 0.32 / 0.05 / 0.04) reproduce the old constants.
uniform float u_horizonFrac;
uniform float u_depthC;
uniform float u_roadHalf;
uniform float u_edgeHalf;
uniform float u_centerHalf;

float roadGlow(vec2 frag, float horizonY, float dashFreq, float duty, float scroll,
               float depthC, float roadHalf, float edgeHalf, float centerHalf) {
  if (frag.y <= horizonY) return 0.0;
  float centerX = u_resolution.x * 0.5;
  float depth = depthC / ((frag.y - horizonY) / u_resolution.x);
  float worldX = (frag.x - centerX) / u_resolution.x * depth;
  float ax = abs(worldX);
  if (ax > roadHalf + edgeHalf) return 0.0;

  float edge = smoothstep(edgeHalf, 0.0, abs(ax - roadHalf));

  float onCenter = smoothstep(centerHalf, 0.0, ax);
  float along = depth * dashFreq + scroll;
  float dash = fract(along) < duty ? 1.0 : 0.0;
  float center = onCenter * dash;

  float glow = max(edge, center);
  float fog = smoothstep(0.0, 1.2, 1.0 / (1.0 + depth * 0.6));
  return glow * fog;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float horizonY = floor(u_resolution.y * u_horizonFrac + 0.5);
  float glow = roadGlow(fragCoord, horizonY, u_dashFreq, u_dashDuty, u_roadScroll,
                        u_depthC, u_roadHalf, u_edgeHalf, u_centerHalf);

  vec3 bg = paletteRGB(0);
  vec3 neon = paletteRGB(4);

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
