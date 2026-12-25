// =============================================================================
//   bioluminescent-tide — glowing bioluminescent tide (animated)
//   GLSL Animated Patterns — batch basic-176 (glow-liquid-cosmic, epic pgen#2958)
// =============================================================================
//
//   fbm tide field thresholded into soft glowing blooms drifting horizontally as
//   the modulatable `tidePhase` advects the field. NO time math — motion comes
//   from u_tidePhase.
//
//   The loader prepends the standard lib chunks; do NOT redeclare them.
//   CPU/GPU parity: seed-randomized `scale` reads its default on the GPU
//   (per-seed variety from u_seed); the colour ramp blends in linear space here,
//   sRGB byte space on the CPU — visually matching.

uniform float u_scale;        // tide scale
uniform float u_threshold;    // bloom threshold
uniform float u_softness;     // glow falloff width
uniform float u_tidePhase;    // already-modulated tide phase (neutral = 0)
uniform float u_granularity;  // zoom knob

const float BLT_TWO_PI = 6.28318530717958647692;

vec3 rampColor(float t) {
  float ft = fract(t) * 7.0;
  int i = int(floor(ft));
  float f = fract(ft);
  vec3 a = paletteRGB(1 + (i % 7));
  vec3 b = paletteRGB(1 + ((i + 1) % 7));
  return linearToSrgb(mix(srgbToLinear(a), srgbToLinear(b), f));
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);

  float k = (u_scale * 1.5) / u_granularity;
  float seedPhase = u_seed * BLT_TWO_PI;
  float xphase = (u_tidePhase / BLT_TWO_PI) * u_scale;

  float px0 = (fragCoord.x / minDim - 0.5) * k;
  float py0 = (fragCoord.y / minDim - 0.5) * k;
  float px = px0 + xphase + seedPhase;
  float py = py0;

  float tide = fbm(vec2(px, py), 5);
  tide = tide * 0.5 + 0.5;
  float glow = smoothstep(u_threshold, u_threshold + u_softness, tide);
  float dens = glow * glow;

  float t = tide + xphase * 0.1;
  vec3 bloom = rampColor(t);
  vec3 bg = paletteRGB(0);

  // §6 u_modActive gate: continuous-ramp twin — both branches blend identically
  // (no hard floor() bucket to diverge), so static byte-matches the CPU mirror.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = mix(bg, bloom, dens);
  } else {
    rgb = mix(bg, bloom, dens);
  }
  outColor = vec4(rgb, 1.0);
}
