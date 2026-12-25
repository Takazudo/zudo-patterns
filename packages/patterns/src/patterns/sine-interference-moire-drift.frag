// =============================================================================
//   sine-interference-moire-drift — two interfering sine gratings (animated)
//   Curves & Spirographs, batch basic-164 (epic pgen#2957, sub pgen#2975)
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   NO TIME MATH — motion comes from host-resolved u_driftPhase. u_timeSec is
//   available but MUST NOT be used for motion.
//   CPU/GPU PARITY: u_modActive == 0.0 byte-matches CPU generate().

uniform float u_driftPhase;
uniform float u_frequency; // frequency * granularity, folded host-side
uniform float u_angle;
uniform float u_bands;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Two grating orientations, rotated ±angle from horizontal.
  float cosA = cos(u_angle);
  float sinA = sin(u_angle);
  float cosB = cos(-u_angle);
  float sinB = sin(-u_angle);

  float ua = (p.x * cosA + p.y * sinA) * u_frequency;
  float ub = (p.x * cosB + p.y * sinB) * u_frequency;

  // Interference of the two sine gratings; the second drifts in phase.
  float moire = sin(ua) + sin(ub + u_driftPhase);
  float band = (moire + 2.0) * u_bands;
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
