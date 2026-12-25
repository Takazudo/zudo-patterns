// =============================================================================
//   solar-flare-corona — radial solar corona flare (animated)
//   GLSL Animated Patterns — batch basic-176 (glow-liquid-cosmic, epic pgen#2958)
// =============================================================================
//
//   Central solar disc with an fbm-perturbed corona radiating outward; the
//   corona noise frame is rotated by the modulatable `flarePhase` so the flares
//   swirl. NO time math — motion comes from u_flarePhase.
//
//   The loader prepends the standard lib chunks; do NOT redeclare them.
//   CPU/GPU parity: seed-randomized `scale` reads its default on the GPU
//   (per-seed variety from u_seed); the colour ramp blends in linear space here,
//   sRGB byte space on the CPU — visually matching.

uniform float u_scale;        // corona noise scale
uniform float u_discRadius;   // solar disc radius (fraction of short edge)
uniform float u_reach;        // corona reach past the disc
uniform float u_flarePhase;   // already-modulated flare phase (neutral = 0)
uniform float u_granularity;  // zoom knob

const float SFC_TWO_PI = 6.28318530717958647692;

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

  float k = (u_scale * 3.0) / u_granularity;
  float seedPhase = u_seed * SFC_TWO_PI;
  float ca = cos(u_flarePhase);
  float sa = sin(u_flarePhase);

  float px = (fragCoord.x / minDim - 0.5 * u_resolution.x / minDim);
  float py = (fragCoord.y / minDim - 0.5 * u_resolution.y / minDim);
  float dist = length(vec2(px, py));

  float sx = (px * ca - py * sa) * k + seedPhase;
  float sy = (px * sa + py * ca) * k;
  float n = fbm(vec2(sx, sy), 4);
  n = n * 0.5 + 0.5;

  float edge = u_discRadius + n * u_reach * u_discRadius;
  float dens = 1.0 - min(1.0, dist / max(0.0001, edge));
  dens = max(0.0, dens);
  dens = dens * dens;

  float t = n + dist;
  vec3 corona = rampColor(t);
  vec3 bg = paletteRGB(0);

  // §6 u_modActive gate: continuous-ramp twin — both branches blend identically
  // (no hard floor() bucket to diverge), so static byte-matches the CPU mirror.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = mix(bg, corona, dens);
  } else {
    rgb = mix(bg, corona, dens);
  }
  outColor = vec4(rgb, 1.0);
}
