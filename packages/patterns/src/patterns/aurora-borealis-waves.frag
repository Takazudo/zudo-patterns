// =============================================================================
//   aurora-borealis-waves — undulating aurora curtains (animated)
//   GLSL Animated Patterns — batch basic-176 (glow-liquid-cosmic, epic pgen#2958)
// =============================================================================
//
//   Vertical aurora curtains: an fbm field stretched vertically into hanging
//   light-sheets, with a top-weighted envelope, advected horizontally by the
//   modulatable `wavePhase`. NO time math — motion comes from u_wavePhase.
//
//   The loader prepends the standard lib chunks; this file must NOT redeclare
//   them. CPU/GPU parity: seed-randomized `scale` reads its default on the GPU
//   (per-seed variety from u_seed); the colour ramp blends in linear space here,
//   sRGB byte space on the CPU — visually matching.

uniform float u_scale;        // curtain scale
uniform float u_stretch;      // vertical stretch
uniform float u_octaves;      // fbm octave count
uniform float u_wavePhase;    // already-modulated wave phase (neutral = 0)
uniform float u_granularity;  // zoom knob

const float ABW_TWO_PI = 6.28318530717958647692;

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
  float seedPhase = u_seed * ABW_TWO_PI;
  float xphase = (u_wavePhase / ABW_TWO_PI) * u_scale;

  float v = fragCoord.y / u_resolution.y;
  float px0 = (fragCoord.x / minDim - 0.5) * k;
  float py0 = (fragCoord.y / minDim - 0.5) * (k / u_stretch);

  float env = max(0.0, 1.0 - v) * max(0.0, 1.0 - v);
  float px = px0 + xphase + seedPhase;
  float py = py0;

  float curtain = fbm(vec2(px, py), u_octaves);
  curtain = curtain * 0.5 + 0.5;
  float sheet = pow(curtain, 2.0);
  float dens = min(1.0, sheet * env * 2.2);

  float t = curtain + xphase * 0.1;
  vec3 cur = rampColor(t);
  vec3 bg = paletteRGB(0);

  // §6 u_modActive gate: continuous-ramp twin — both branches blend identically
  // (no hard floor() bucket to diverge), so static byte-matches the CPU mirror.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = mix(bg, cur, dens);
  } else {
    rgb = mix(bg, cur, dens);
  }
  outColor = vec4(rgb, 1.0);
}
