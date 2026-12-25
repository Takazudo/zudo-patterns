// =============================================================================
//   fbm-field-drift — drifting fractal-Brownian-motion noise field (animated)
//   Noise, Flow & Marble batch basic-168 (epic pgen#2957, sub pgen#2979)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) —
//   DO NOT redeclare those. The `transform` chunk provides patternFragCoord();
//   the `helpers2` chunk provides valueNoise() (hash21-lattice value noise).
//
//   NO TIME MATH — motion comes from host-resolved u_driftPhase.
//
//   CPU/GPU PARITY:
//     The local fbmVN() below mirrors fbm2D() in _gpu-parity-noise.ts EXACTLY
//     (same value-noise lib call, same octave loop, same float ordering). When
//     u_modActive == 0.0 the GPU buckets the same fBm height with the same hard
//     floor() the CPU generate() uses → byte-match at driftPhase=0.
//
//   We do NOT use the lib fbm(): it sums simplexNoise2D (hash22 gradients) and
//   its own header documents CPU/GPU pixel-equality is NOT guaranteed. valueNoise
//   (hash21 lattice) IS parity-safe, so we build fbmVN on top of it.

uniform float u_freq;        // noise frequency (cells across short axis); granularity folded in JS
uniform float u_driftPhase;  // host-resolved lateral drift (neutral 0 = static)
uniform float u_octaves;     // fBm octave count (bounded 1..6)
uniform float u_bandCount;   // palette bands over the [0,1] fBm height

// Value-noise fBm — mirror of fbm2D() in _gpu-parity-noise.ts. valueNoise() is
// the hash21-lattice value noise from helpers2.glsl (parity-safe).
float fbmVN(vec2 p, int oct) {
  float sum = 0.0;
  float amp = 0.5;
  float freq = 1.0;
  for (int i = 0; i < 6; i++) {
    if (i >= oct) break;
    sum += amp * valueNoise(p * freq);
    freq *= 2.0;
    amp *= 0.5;
  }
  return sum;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  // Sample coord: scale by frequency, add lateral drift to x.
  vec2 s = vec2(uv.x * u_freq + u_driftPhase, uv.y * u_freq);

  int oct = int(u_octaves);
  float h = fbmVN(s, oct);

  float bandF = floor(h * u_bandCount);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must byte-match CPU generate().
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth blend between adjacent bands for soft drift.
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(h * u_bandCount));
  }

  outColor = vec4(rgb, 1.0);
}
