// =============================================================================
//   sliding-sawtooth-bands — sawtooth ramp bands sliding sideways (animated)
//   Basics Wave 1, batch basic-147 (zigzag-chevron family, epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled shader. Lib chunks are prepended — DO NOT
//   redeclare. PALETTE_SIZE / paletteRGB() come from lib/palette.glsl.
//
//   NO TIME MATH — motion comes from host-resolved u_slidePhase. u_timeSec MUST
//   NOT be used.
//
//   CPU/GPU PARITY: at u_modActive == 0.0 the GPU output matches CPU generate()
//   pixel-for-pixel — the asymmetric sawtooth ramp, then hard floor() bucket.

uniform float u_bands;      // band stack across the short edge (BASE_BANDS*granularity)
uniform float u_slidePhase; // host-resolved sideways slide; neutral 0 = static
uniform float u_rampAmp;    // sawtooth ramp amplitude (band units)
uniform float u_rampFreq;   // sawtooth tooth frequency down the height

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Sawtooth ramp of y → asymmetric horizontal displacement (cliff + slope).
  float ty = p.y * u_rampFreq;
  float saw = ty - floor(ty);

  // Band coordinate: horizontal stack + sawtooth ramp + sideways slide.
  float band = p.x * u_bands + saw * u_rampAmp + u_slidePhase;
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
