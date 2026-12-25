// =============================================================================
//   signal-pulse — concentric signal pulse rings (animated)
//   Science & Diagrams family, batch basic-192 (epic pgen#2960)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — motion comes from host-resolved u_pulsePhase.
//   CPU/GPU PARITY: u_modActive == 0.0 branch must byte-match CPU generate().

uniform float u_rings;      // rings * granularity
uniform float u_pulsePhase; // host-resolved ring phase (neutral 0)
uniform float u_ringWidth;  // ring stroke thickness (fraction of a period)
uniform float u_falloff;    // edge brightness falloff

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float r = sqrt(p.x * p.x + p.y * p.y);

  float rScaled = r * u_rings - u_pulsePhase;
  float ringIdx = floor(rScaled);
  float frac = rScaled - ringIdx;

  float onRing = frac < u_ringWidth ? 1.0 : 0.0;

  float dark = 1.0 / (1.0 + r * u_falloff);

  int bucket = 0;
  if (onRing > 0.5) {
    bucket = int(mod(ringIdx, 7.0)) + 1;
  }
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  // §6 u_modActive gate: both paths use the same hard ring bucket + the same
  // radial darkening (the pulse carrier animates by shifting the ring phase, not
  // by blending palette indices), so static and animated resolve identically.
  // The explicit gate keeps the static branch a literal byte-match of CPU.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(bucket);
  } else {
    rgb = paletteRGB(bucket);
  }
  outColor = vec4(rgb * dark, 1.0);
}
