// =============================================================================
//   ric-rac-zigzag-wave — travelling ric-rac zigzag bands (animated)
//   Basics Wave 1, batch basic-148 (waves-scallops), epic pgen#2934
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. PALETTE_SIZE/
//   paletteRGB from palette.glsl; patternFragCoord() from transform.glsl.
//
//   NO TIME MATH — motion from host-resolved u_zigzagPhase. At u_modActive==0.0
//   the GPU hard floor()-buckets the band coord so it byte-matches CPU
//   generate(); the modulated branch interpolates between bands.

uniform float u_band;         // band height px (= BASE_BAND / granularity)
uniform float u_zigzagPhase;  // host-resolved vertical scroll px; neutral 0
uniform float u_zigzagAmp;    // zigzag horizontal throw px
uniform float u_zigzagLength; // zigzag wavelength px

// Triangle (zigzag) wave in [-1,1], period 1. Mirrors triangle() in the .ts.
float triangleWave(float t) {
  float f = fract(t);
  return 4.0 * abs(f - 0.5) - 1.0;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float disp = u_zigzagAmp * triangleWave(fragCoord.x / u_zigzagLength);
  float coord = (fragCoord.y - disp + u_zigzagPhase) / u_band;
  float bucketF = floor(coord);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(coord));
  }

  outColor = vec4(rgb, 1.0);
}
