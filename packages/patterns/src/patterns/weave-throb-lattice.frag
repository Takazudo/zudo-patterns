// =============================================================================
//   weave-throb-lattice — an over/under weave grid that pulses (throbs)
//   (animated). Batch basic-158, epic pgen#2956 (Knots, Braids & Interlace).
// =============================================================================
//   NO TIME MATH — motion from host-resolved u_weaveThrobPhase.
//   u_timeSec is available but MUST NOT be used for motion.
//   CPU/GPU parity: u_modActive==0.0 branch matches CPU generate().

uniform float u_weaveThrobPhase; // diagonal pulse sweep offset
uniform float u_cellScale;       // base weave cell period * granularity
uniform float u_weaveBands;      // band count within a weave cell
uniform float u_throbGain;       // brightness pulse gain

const float WTL_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 uv = fragCoord / u_cellScale;

  // Basket weave: over/under by cell parity. Warp/weft alternate per checker.
  float cx = floor(uv.x);
  float cy = floor(uv.y);
  bool over = mod(cx + cy, 2.0) == 0.0;
  float warp = uv.x * u_weaveBands;
  float weft = uv.y * u_weaveBands;
  float band = over ? warp : weft;

  float bucketF = floor(band);

  // Throb pulse sweeps diagonally; brightness modulated by the phase.
  float pulse = 0.5 + 0.5 * sin((uv.x + uv.y - u_weaveThrobPhase) * WTL_TWO_PI);
  float shade = (1.0 - u_throbGain * 0.5) + u_throbGain * 0.5 * pulse * 2.0;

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

  outColor = vec4(clamp(rgb * shade, 0.0, 1.0), 1.0);
}
