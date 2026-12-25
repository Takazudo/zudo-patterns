// =============================================================================
//   celtic-whirl-medallion — a Celtic knotwork medallion that whirls about its
//   center (animated). Batch basic-158, epic pgen#2956.
// =============================================================================
//   NO TIME MATH — motion from host-resolved u_celticWhirlPhase.
//   u_timeSec is available but MUST NOT be used for motion.
//   CPU/GPU parity: u_modActive==0.0 branch matches CPU generate().

uniform float u_celticWhirlPhase; // medallion whirl (rotation) offset
uniform float u_radialK;          // base radial ring density * granularity
uniform float u_plaits;           // angular plait count
uniform float u_knotWeave;        // over/under weave strength

const float CWM_TWO_PI = 6.28318530717958647692;
const float CWM_PI = 3.14159265358979323846;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float r = length(p);
  float angle = atan(p.y, p.x) + u_celticWhirlPhase * CWM_TWO_PI;

  // Celtic interlace: radial knot rings crossed by angular plaits, with a weave
  // term mixing the two so they over/under like knotwork.
  float ring = r * u_radialK;
  float plait = angle / CWM_TWO_PI * u_plaits;
  float weave = u_knotWeave * sin((ring + plait) * CWM_PI);
  float band = ring + plait + weave;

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
