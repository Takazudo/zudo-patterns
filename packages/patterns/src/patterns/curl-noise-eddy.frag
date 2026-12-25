// =============================================================================
//   curl-noise-eddy — divergence-free curl-noise eddy field (animated)
//   Noise, Flow & Marble batch basic-168 (epic pgen#2957, sub pgen#2979)
// =============================================================================
//
//   User-source half. Lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, helpers2, palette) are prepended — DO NOT redeclare. curlNoise() (the
//   curl of the hash21-lattice valueNoise) comes from helpers2.glsl and is
//   parity-safe; it uses the same eps=0.001 central differences as curlNoise2D()
//   in _gpu-parity-noise.ts.
//
//   NO TIME MATH — motion comes from host-resolved u_eddyPhase.
//
//   CPU/GPU PARITY: the curl vector and the |curl|^2 energy band use the same
//   math the CPU generate() uses (no sqrt, fract() == x-floor(x)); the static
//   branch buckets with the same hard floor() → byte-match at eddyPhase=0.

uniform float u_freq;       // potential-field frequency; granularity folded JS-side
uniform float u_eddyPhase;  // host-resolved eddy drift (neutral 0 = static)
uniform float u_swirlGain;  // |curl|^2 amplification before banding
uniform float u_bandCount;  // palette bands over the [0,1) swirl field

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / minDim;

  // Potential-field sample: scale by frequency, add lateral drift to x.
  vec2 s = vec2(uv.x * u_freq + u_eddyPhase, uv.y * u_freq);

  vec2 c = curlNoise(s);
  // Swirl energy = |curl|^2 (no sqrt — bit-parity), amplified then fract-folded.
  float energy = c.x * c.x + c.y * c.y;
  float v = fract(energy * u_swirlGain);

  float bandF = floor(v * u_bandCount);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must byte-match CPU generate().
    int bucket = int(mod(bandF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth blend between adjacent bands for soft churn.
    int i0 = int(mod(bandF, float(PALETTE_SIZE)));
    int i1 = int(mod(bandF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(v * u_bandCount));
  }

  outColor = vec4(rgb, 1.0);
}
