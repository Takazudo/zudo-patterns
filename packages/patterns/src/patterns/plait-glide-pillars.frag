// =============================================================================
//   plait-glide-pillars — vertical plait columns that glide (scroll) in
//   alternating directions (animated). Batch basic-158, epic pgen#2956.
// =============================================================================
//   NO TIME MATH — motion from host-resolved u_plaitGlidePhase.
//   u_timeSec is available but MUST NOT be used for motion.
//   CPU/GPU parity: u_modActive==0.0 branch matches CPU generate().

uniform float u_plaitGlidePhase; // vertical glide scroll offset
uniform float u_cellScale;       // base pillar period * granularity
uniform float u_pillars;         // number of vertical plait pillars
uniform float u_plaitTwist;      // over/under crossing strength

const float PGP_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 uv = fragCoord / u_cellScale;

  float pillar = floor(uv.x * u_pillars);
  // Alternate glide direction per pillar.
  float dir = mod(pillar, 2.0) == 0.0 ? 1.0 : -1.0;
  float scroll = uv.y + dir * u_plaitGlidePhase;
  float twist = u_plaitTwist * sin((uv.x + scroll) * PGP_TWO_PI);
  float band = pillar + scroll + twist;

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
