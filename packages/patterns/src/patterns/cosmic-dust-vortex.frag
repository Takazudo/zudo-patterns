// =============================================================================
//   cosmic-dust-vortex — swirling cosmic dust vortex (animated)
//   GLSL Animated Patterns — batch basic-176 (glow-liquid-cosmic, epic pgen#2958)
// =============================================================================
//
//   fbm dust angularly twisted by a radius-dependent swirl about the canvas
//   center so the dust spirals into a vortex, rotated by the modulatable
//   `swirlPhase`. NO time math — motion comes from u_swirlPhase.
//
//   The loader prepends the standard lib chunks; do NOT redeclare them.
//   CPU/GPU parity: seed-randomized `scale` reads its default on the GPU
//   (per-seed variety from u_seed); the colour ramp blends in linear space here,
//   sRGB byte space on the CPU — visually matching.

uniform float u_scale;        // dust scale
uniform float u_swirl;        // swirl strength
uniform float u_octaves;      // fbm octave count
uniform float u_swirlPhase;   // already-modulated swirl phase (neutral = 0)
uniform float u_granularity;  // zoom knob

const float CDV_TWO_PI = 6.28318530717958647692;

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
  float seedPhase = u_seed * CDV_TWO_PI;

  float px0 = (fragCoord.x - u_resolution.x * 0.5) / minDim;
  float py0 = (fragCoord.y - u_resolution.y * 0.5) / minDim;
  float r = length(vec2(px0, py0));

  float ang = atan(py0, px0) + u_swirl * r + u_swirlPhase;
  float sx = cos(ang) * r * k + seedPhase;
  float sy = sin(ang) * r * k;

  float dust = fbm(vec2(sx, sy), u_octaves);
  dust = dust * 0.5 + 0.5;
  float dens = min(1.0, dust * (1.3 - min(1.0, r)));
  dens = max(0.0, dens);

  float t = dust + r * 0.5;
  vec3 dustColor = rampColor(t);
  vec3 bg = paletteRGB(0);

  // §6 u_modActive gate: continuous-ramp twin — both branches blend identically
  // (no hard floor() bucket to diverge), so static byte-matches the CPU mirror.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = mix(bg, dustColor, dens);
  } else {
    rgb = mix(bg, dustColor, dens);
  }
  outColor = vec4(rgb, 1.0);
}
