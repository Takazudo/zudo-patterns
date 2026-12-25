// =============================================================================
//   zigzag-scroll-drift — horizontally drifting zigzag bands (animated)
//   Basics Wave 1, batch basic-147 (zigzag-chevron family, epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled shader. Lib chunks (precision, uniforms,
//   transform, hash, noise2d, fbm, palette, helpers2) are prepended — DO NOT
//   redeclare. PALETTE_SIZE / paletteRGB() come from lib/palette.glsl.
//
//   NO TIME MATH — motion comes from host-resolved u_scrollPhase. u_timeSec
//   MUST NOT be used.
//
//   CPU/GPU PARITY: at u_modActive == 0.0 the GPU output matches CPU generate()
//   pixel-for-pixel — same centered normalization, same triangular zigzag, same
//   hard floor() bucketing.

uniform float u_bands;       // vertical zigzag bands across the short edge
uniform float u_scrollPhase; // host-resolved sideways drift; neutral 0 = static
uniform float u_zigAmp;      // sideways zigzag amplitude (band units)
uniform float u_zigFreq;     // vertical zigzag frequency (teeth down the height)

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Triangular wave of y → the sideways zigzag wobble.
  float ty = p.y * u_zigFreq;
  float tri = abs(ty - floor(ty) - 0.5) * 2.0;

  // Band coordinate: horizontal stack + zigzag wobble + sideways drift.
  float band = p.x * u_bands + tri * u_zigAmp + u_scrollPhase;
  float bucketF = floor(band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
