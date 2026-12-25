// =============================================================================
//   roller-wave-tide-scroll — rolling sine-wave tide bands (animated)
//   Basics Wave 1, batch basic-148 (waves-scallops), epic pgen#2934
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends the
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. transform provides patternFragCoord().
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//   u_palette[24], v_uv, outColor, u_modActive. PALETTE_SIZE / paletteRGB come
//   from palette.glsl. The time uniform exists but MUST NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_tidePhase. CPU/GPU parity:
//   at u_modActive==0.0 the GPU hard floor()-buckets the band coord exactly as
//   CPU generate(); the modulated branch may interpolate between bands.

uniform float u_band;        // band height px (= BASE_BAND / granularity)
uniform float u_tidePhase;   // host-resolved vertical scroll (px); neutral 0
uniform float u_waveAmp;     // roller amplitude px
uniform float u_waveLength;  // roller wavelength px
uniform float u_harmonics;   // active summed harmonics (1..4)

const float RW_TWO_PI = 6.28318530717958647692;

// Summed-harmonic roller displacement at column x. Mirrors waveSum() in the .ts.
float waveSum(float x) {
  float s = 0.0;
  for (int k = 1; k <= 4; k++) {
    float fk = float(k);
    float isActive = (fk <= u_harmonics) ? 1.0 : 0.0;
    s += isActive * (u_waveAmp / fk) * sin(RW_TWO_PI * fk * x / u_waveLength);
  }
  return s;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float disp = waveSum(fragCoord.x);
  float coord = (fragCoord.y - disp + u_tidePhase) / u_band;
  float bucketF = floor(coord);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent bands.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(coord));
  }

  outColor = vec4(rgb, 1.0);
}
