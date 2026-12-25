// =============================================================================
//   chevron-march-advance — marching chevron rows (animated)
//   Basics Wave 1, batch basic-147 (zigzag-chevron family, epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends the
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. patternFragCoord() gives pixel-space
//   coords; PALETTE_SIZE and paletteRGB() come from lib/palette.glsl.
//
//   NO TIME MATH — motion comes from host-resolved u_marchPhase (the host runs
//   resolveModulatedParams before buildUniforms). u_timeSec MUST NOT be used.
//
//   CPU/GPU PARITY: at u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel — same centered normalization, the same
//   triangular-wave chevron field, the same hard floor() bucketing.

uniform float u_rows;        // chevron rows across the short edge (BASE_ROWS*granularity)
uniform float u_marchPhase;  // host-resolved scroll offset; neutral 0 = static
uniform float u_peakAmp;     // chevron peak amplitude (row units)
uniform float u_peakFreq;    // zigzag repeats across the width

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float row = p.y * u_rows;

  // Triangular wave in [0,1): the chevron "v" profile.
  float t = p.x * u_peakFreq;
  float tri = abs(t - floor(t) - 0.5) * 2.0;

  // Band coordinate: row stack + chevron displacement + scroll.
  float band = row + tri * u_peakAmp + u_marchPhase;
  float bucketF = floor(band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
