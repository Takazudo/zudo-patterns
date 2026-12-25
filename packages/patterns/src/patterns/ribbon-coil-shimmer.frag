// =============================================================================
//   ribbon-coil-shimmer — twisting ribbons whose coil ripples with a traveling
//   shimmer (animated). Batch basic-158, epic pgen#2956.
// =============================================================================
//   NO TIME MATH — motion from host-resolved u_ribbonCoilPhase.
//   u_timeSec is available but MUST NOT be used for motion.
//   CPU/GPU parity: u_modActive==0.0 branch matches CPU generate().

uniform float u_ribbonCoilPhase; // shimmer ripple travel offset
uniform float u_cellScale;       // base ribbon period * granularity
uniform float u_ribbons;         // number of ribbons
uniform float u_coilTwist;       // coil twist strength along the ribbon
uniform float u_shimmerGain;     // shimmer brightness gain

const float RCS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 uv = fragCoord / u_cellScale;

  // Diagonal ribbon coordinate; the coil twists along the ribbon length.
  float diag = uv.x + uv.y;
  float ribbon = floor(diag * u_ribbons * 0.25);
  float coil = u_coilTwist * sin((uv.x - uv.y) * RCS_TWO_PI);
  float band = ribbon + diag + coil;

  float bucketF = floor(band);

  // Shimmer ripple travels along the coil with the phase.
  float shimmer = 0.5 + 0.5 * sin((diag - u_ribbonCoilPhase) * RCS_TWO_PI);
  float shade = (1.0 - u_shimmerGain * 0.4) + u_shimmerGain * 0.4 * shimmer * 2.0;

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
