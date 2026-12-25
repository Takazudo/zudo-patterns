// =============================================================================
//   marble-vein-undulate — sine-banded marble with noise-swirled veins (animated)
//   Noise, Flow & Marble batch basic-168 (epic pgen#2957, sub pgen#2979)
// =============================================================================
//
//   User-source half. Lib chunks prepended — DO NOT redeclare. valueNoise()
//   (hash21-lattice) from helpers2.glsl is parity-safe.
//
//   NO TIME MATH — motion comes from host-resolved u_swirlPhase.
//
//   CPU/GPU PARITY: the turbulence term uses valueNoise() (mirror of
//   valueNoise2D() in _gpu-parity-noise.ts) and the static branch buckets the
//   same sin(...) with the same hard floor() the CPU generate() uses → byte-match
//   at swirlPhase=0.

uniform float u_freq;        // base noise frequency; granularity folded JS-side
uniform float u_swirlPhase;  // host-resolved swirl drift (neutral 0 = static)
uniform float u_veinFreq;    // marble vein frequency (bands across field)
uniform float u_turbulence;  // turbulence strength swirling the veins

const float MVS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  vec2 s = uv * u_freq;

  // Turbulence: value noise sampled at a swirlPhase-shifted coord.
  float turb = valueNoise(vec2(s.x + u_swirlPhase, s.y));

  // Marble: sine of x perturbed by turbulence, mapped to [0,1).
  float veinArg = s.x * u_veinFreq + u_turbulence * turb;
  float marble = 0.5 + 0.5 * sin(veinArg * MVS_TWO_PI);

  float bandF = floor(marble * float(PALETTE_SIZE));

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(marble * float(PALETTE_SIZE)));
  }

  outColor = vec4(rgb, 1.0);
}
