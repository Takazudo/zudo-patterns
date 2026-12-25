// =============================================================================
//   guilloche-shimmer — guilloché radial-rosette banding (animated)
//   Curves & Spirographs, batch basic-164 (epic pgen#2957, sub pgen#2975)
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   NO TIME MATH — motion comes from host-resolved u_shimmerPhase. u_timeSec is
//   available but MUST NOT be used for motion.
//   CPU/GPU PARITY: u_modActive == 0.0 byte-matches CPU generate().

uniform float u_shimmerPhase;
uniform float u_lobes;
uniform float u_amp;
uniform float u_rings;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float rm = sqrt(p.x * p.x + p.y * p.y);
  float angle = atan(p.y, p.x);

  float rosette = rm + u_amp * sin(u_lobes * angle + u_shimmerPhase);
  float band = rosette * u_rings;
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
