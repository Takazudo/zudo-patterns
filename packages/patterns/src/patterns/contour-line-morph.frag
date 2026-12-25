// =============================================================================
//   contour-line-morph — migrating topographic contour bands (animated)
//   Science & Diagrams family, batch basic-192 (epic pgen#2960)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — motion comes from host-resolved u_morphPhase.
//   CPU/GPU PARITY: u_modActive == 0.0 branch must byte-match CPU generate().

uniform float u_freq;        // freq * granularity
uniform float u_morphPhase;  // host-resolved level shift (neutral 0)
uniform float u_levels;      // contour band count
uniform float u_lineWidth;   // contour line thickness (fraction of a band)

const float CLM_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float ux = (fragCoord.x - u_resolution.x * 0.5) / shortEdge;
  float uy = (fragCoord.y - u_resolution.y * 0.5) / shortEdge;

  // Smooth height field — same summation order as CPU generate().
  float s1 = sin(ux * u_freq * CLM_TWO_PI);
  float s2 = sin(uy * u_freq * CLM_TWO_PI);
  float s3 = sin((ux + uy) * (u_freq * 0.7) * CLM_TWO_PI);
  float h = (s1 + s2 + s3) * (1.0 / 6.0) + 0.5;

  float scaled = (h + u_morphPhase) * u_levels;
  float band = floor(scaled);
  float frac = scaled - band;

  float onLine = frac < u_lineWidth ? 1.0 : 0.0;

  // Bucket selection — line = palette[1]; fills cycle palette[2..7].
  int bucket;
  if (onLine > 0.5) {
    bucket = 1;
  } else {
    bucket = int(mod(band, 6.0)) + 2;
  }
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  // §6 u_modActive gate: both paths use the same hard floor() band bucket (the
  // morph carrier animates by shifting the field level, not by interpolating
  // palette indices), so static and animated resolve identically. The explicit
  // gate keeps the static branch a literal byte-match of CPU generate().
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(bucket);
  } else {
    rgb = paletteRGB(bucket);
  }
  outColor = vec4(rgb, 1.0);
}
