// =============================================================================
//   nebula-veil-drift — drifting nebula veil (animated)
//   GLSL Animated Patterns — batch basic-176 (glow-liquid-cosmic, epic pgen#2958)
// =============================================================================
//
//   Multi-octave fbm cloud TRANSLATED (drifted) along a diagonal by the
//   modulatable `driftPhase`, with a ridged second fbm layer painting bright
//   veil filaments. A rich fg ramp colours the cloud over a dark bg. NO time
//   math in this shader — drift comes from host-resolved u_driftPhase.
//
//   The loader prepends the standard lib chunks (precision, uniforms, transform,
//   hash, noise2d, fbm, palette); this file must NOT redeclare them.
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//     1. Seed-randomized `scale` reads its DEFAULT on the GPU; per-seed variety
//        comes from u_seed below.
//     2. The colour ramp blends in LINEAR space here; the CPU mirror blends in
//        sRGB byte space for speed. Visually matching.

uniform float u_scale;        // cloud scale
uniform float u_octaves;      // fbm octave count
uniform float u_veil;         // veil filament-layer weight
uniform float u_driftPhase;   // already-modulated drift phase (neutral = 0)
uniform float u_granularity;  // zoom knob; larger = coarser

const float NVD_TWO_PI = 6.28318530717958647692;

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
  float seedPhase = u_seed * NVD_TWO_PI;
  float dphase = (u_driftPhase / NVD_TWO_PI) * u_scale;

  float px0 = (fragCoord.x / minDim - 0.5) * k;
  float py0 = (fragCoord.y / minDim - 0.5) * k;
  float px = px0 + dphase + seedPhase;
  float py = py0 + dphase * 0.6;

  float cloud = fbm(vec2(px, py), u_octaves);
  cloud = cloud * 0.5 + 0.5;

  float fil = abs(fbm(vec2(px * 2.1 + 5.0, py * 2.1 - 9.0), 4));
  float filament = pow(1.0 - fil, 4.0) * u_veil;

  float dens = min(1.0, cloud + filament);
  dens = dens * dens;

  float t = cloud + filament * 0.5;
  vec3 cloudColor = rampColor(t);
  vec3 bg = paletteRGB(0);

  // §6 u_modActive gate: this fbm twin blends continuously in both branches
  // (the cloud ramp is already smooth — there is no hard floor() bucket to
  // diverge), so the static (byte-match) and modulated branches are identical.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = mix(bg, cloudColor, dens);
  } else {
    rgb = mix(bg, cloudColor, dens);
  }
  outColor = vec4(rgb, 1.0);
}
