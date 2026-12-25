// =============================================================================
//   duotone-sweep — sweeping duotone band (animated)
//   print-halftone-dither family, batch basic-200 (Epic pgen#2960 Wave 6)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Loader prepends the
//   standard lib chunks — DO NOT redeclare. transform provides patternFragCoord().
//
//   NO TIME MATH IN THIS SHADER. Motion comes from host-resolved u_sweepPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel (same diagonal banded gradient, same split
//   threshold).
//
//   Uniforms — list/order MUST match buildUniforms() in duotone-sweep.ts.

uniform float u_bands;      // band count (= BASE_BANDS * granularity)
uniform float u_sweepPhase; // host-resolved sweep phase (neutral 0 = static)
uniform float u_split;      // shadow/highlight tone split

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);

  // Diagonal banded gradient swept by the host-resolved phase.
  float t = (fragCoord.x + fragCoord.y) / (shortEdge * 2.0) * u_bands + u_sweepPhase;
  float local = t - floor(t);

  vec3 shadow = paletteRGB(1);
  vec3 highlight = paletteRGB(4);

  // §6 u_modActive gate: static branch hard-thresholds the split (byte-stable vs
  // CPU); modulated branch softens the band edge for a smoother sweep.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = (local < u_split) ? shadow : highlight;
  } else {
    float edge = smoothstep(u_split - 0.04, u_split + 0.04, local);
    rgb = mix(shadow, highlight, edge);
  }

  outColor = vec4(rgb, 1.0);
}
