// =============================================================================
//   isobar-sweep — drifting weather-map isobar contours (animated)
//   Science & Diagrams family, batch basic-192 (epic pgen#2960)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — motion comes from host-resolved u_driftPhase.
//   CPU/GPU PARITY: u_modActive == 0.0 branch must byte-match CPU generate().

uniform float u_isobars;    // isobars * granularity
uniform float u_driftPhase; // host-resolved field drift (neutral 0)
uniform float u_wellDepth;  // radial pressure-well depth
uniform float u_lineWidth;  // isobar line thickness (fraction of a band)

const float ISB_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  // Pressure field — same summation order as CPU generate().
  float r = sqrt(p.x * p.x + p.y * p.y);
  float well = -r * u_wellDepth;
  float grad = sin((p.x + u_driftPhase) * ISB_TWO_PI);
  float field = well + grad * 0.5;

  float scaled = field * u_isobars;
  float band = floor(scaled);
  float frac = scaled - band;
  float lineDist = min(frac, 1.0 - frac);
  float onLine = lineDist < (u_lineWidth * 0.5) ? 1.0 : 0.0;

  int bucket;
  if (onLine > 0.5) {
    bucket = 1;
  } else {
    bucket = int(mod(band, 6.0)) + 2;
  }
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  // §6 u_modActive gate: both paths use the same hard floor() band bucket (the
  // drift carrier animates by shifting the pressure field, not by blending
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
