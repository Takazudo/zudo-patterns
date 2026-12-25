// =============================================================================
//   smoke-wisp-billow — billowing turbulent smoke wisps (animated)
//   Noise, Flow & Marble batch basic-168 (epic pgen#2957, sub pgen#2979)
// =============================================================================
//
//   User-source half. Lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, helpers2, palette) are prepended — DO NOT redeclare. valueNoise() (the
//   hash21-lattice value noise) comes from helpers2.glsl and is parity-safe.
//
//   NO TIME MATH — motion comes from host-resolved u_billowPhase.
//
//   CPU/GPU PARITY: turbFbm() below mirrors turbFbm() in smoke-wisp-billow.ts
//   EXACTLY (same valueNoise lib call, same `abs(2n-1)` turbulence fold, same
//   octave loop and float ordering). The static branch buckets the same turbulence
//   value with the same hard floor() → byte-match at billowPhase=0.
//
//   We do NOT use the lib fbm(): it sums simplexNoise2D (hash22 gradients) whose
//   header documents CPU/GPU pixel-equality is NOT guaranteed.

uniform float u_freq;         // noise frequency; granularity folded JS-side
uniform float u_billowPhase;  // host-resolved billow drift (neutral 0 = static)
uniform float u_octaves;      // turbulence octave count (bounded 1..6)
uniform float u_bandCount;    // palette bands over the turbulence value

// Turbulence fBm — mirror of turbFbm() in smoke-wisp-billow.ts.
float turbFbm(vec2 p, int oct) {
  float sum = 0.0;
  float amp = 0.5;
  float freq = 1.0;
  for (int i = 0; i < 6; i++) {
    if (i >= oct) break;
    float n = valueNoise(p * freq);
    float t = abs(2.0 * n - 1.0);
    sum += amp * t;
    freq *= 2.0;
    amp *= 0.5;
  }
  return sum;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  // Sample coord: scale by frequency, add billow drift to y (plume rises).
  vec2 s = vec2(uv.x * u_freq, uv.y * u_freq + u_billowPhase);

  int oct = int(u_octaves);
  float h = turbFbm(s, oct);

  float bandF = floor(h * u_bandCount);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(h * u_bandCount));
  }

  outColor = vec4(rgb, 1.0);
}
