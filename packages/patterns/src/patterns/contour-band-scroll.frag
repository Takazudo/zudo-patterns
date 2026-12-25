// =============================================================================
//   contour-band-scroll — scrolling topographic contour bands over fBm (animated)
//   Noise, Flow & Marble batch basic-168 (epic pgen#2957, sub pgen#2979)
// =============================================================================
//
//   User-source half. Lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, helpers2, palette) are prepended — DO NOT redeclare. valueNoise() (the
//   hash21-lattice value noise) comes from helpers2.glsl and is parity-safe.
//
//   NO TIME MATH — motion comes from host-resolved u_scrollPhase.
//
//   CPU/GPU PARITY: fbmVN() below mirrors fbm2D() in _gpu-parity-noise.ts EXACTLY
//   (same valueNoise lib call, same octave loop, same float ordering); the static
//   branch buckets the same scrolled contour coord (fract == x-floor(x)) with the
//   same hard floor() the CPU generate() uses → byte-match at scrollPhase=0.
//
//   We do NOT use the lib fbm(): it sums simplexNoise2D (hash22 gradients) whose
//   header documents CPU/GPU pixel-equality is NOT guaranteed.

uniform float u_freq;         // noise frequency; granularity folded JS-side
uniform float u_scrollPhase;  // host-resolved contour scroll (neutral 0 = static)
uniform float u_contourFreq;  // contour rings over the [0,1] fBm height
uniform float u_octaves;      // fBm octave count (bounded 1..6)

// Value-noise fBm — mirror of fbm2D() in _gpu-parity-noise.ts.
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

  vec2 s = uv * u_freq;

  int oct = int(u_octaves);
  float h = fbmVN(s, oct);

  // Contour coordinate: slice the height, scroll it, fold into [0,1).
  float v = fract(h * u_contourFreq + u_scrollPhase);

  float bandF = floor(v * float(PALETTE_SIZE));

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(v * float(PALETTE_SIZE)));
  }

  outColor = vec4(rgb, 1.0);
}
