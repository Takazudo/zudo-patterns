// =============================================================================
//   ridged-multifractal-pulse — ridged multifractal noise, pulsing drift (animated)
//   Noise, Flow & Marble batch basic-168 (epic pgen#2957, sub pgen#2979)
// =============================================================================
//
//   User-source half. Lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, helpers2, palette) are prepended — DO NOT redeclare. valueNoise() (the
//   hash21-lattice value noise) comes from helpers2.glsl and is parity-safe.
//
//   NO TIME MATH — motion comes from host-resolved u_pulsePhase.
//
//   CPU/GPU PARITY: ridgedFbm() below mirrors ridgedFbm() in
//   ridged-multifractal-pulse.ts EXACTLY (same valueNoise lib call, same
//   `1 - abs(2n-1)` ridge fold, same octave loop and float ordering). The static
//   branch buckets the same ridge height with the same hard floor() → byte-match
//   at pulsePhase=0.
//
//   We do NOT use the lib fbm(): it sums simplexNoise2D (hash22 gradients) whose
//   header documents CPU/GPU pixel-equality is NOT guaranteed. valueNoise (hash21
//   lattice) IS parity-safe, so we build ridgedFbm on top of it.

uniform float u_freq;        // noise frequency; granularity folded JS-side
uniform float u_pulsePhase;  // host-resolved drift (neutral 0 = static)
uniform float u_octaves;     // ridge octave count (bounded 1..6)
uniform float u_bandCount;   // palette bands over the ridge height

// Ridged multifractal fBm — mirror of ridgedFbm() in ridged-multifractal-pulse.ts.
float ridgedFbm(vec2 p, int oct) {
  float sum = 0.0;
  float amp = 0.5;
  float freq = 1.0;
  for (int i = 0; i < 6; i++) {
    if (i >= oct) break;
    float n = valueNoise(p * freq);
    float r = 1.0 - abs(2.0 * n - 1.0);
    sum += amp * (r * r);
    freq *= 2.0;
    amp *= 0.5;
  }
  return sum;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  // Sample coord: scale by frequency, add drift to x.
  vec2 s = vec2(uv.x * u_freq + u_pulsePhase, uv.y * u_freq);

  int oct = int(u_octaves);
  float h = ridgedFbm(s, oct);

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
