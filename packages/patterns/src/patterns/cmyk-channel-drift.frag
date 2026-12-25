// =============================================================================
//   cmyk-channel-drift — drifting CMYK channel separation (animated)
//   print-halftone-dither family, batch basic-200 (Epic pgen#2960 Wave 6)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Loader prepends the
//   standard lib chunks — DO NOT redeclare. transform provides patternFragCoord().
//
//   NO TIME MATH IN THIS SHADER. Motion comes from host-resolved u_driftPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel (same per-channel stripe lattice, same additive
//   color combine).
//
//   Uniforms — list/order MUST match buildUniforms() in cmyk-channel-drift.ts.

uniform float u_band;        // stripe width px (= BASE_BAND / granularity)
uniform float u_driftPhase;  // host-resolved drift phase (neutral 0 = static)
uniform float u_driftAmount; // max horizontal channel offset px

vec3 channelColor(int c) {
  if (c == 0) return paletteRGB(1);
  if (c == 1) return paletteRGB(3);
  return paletteRGB(5);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float drift = u_driftAmount * sin(u_driftPhase);

  vec3 sum = vec3(0.0);
  for (int c = 0; c < 3; c++) {
    float off = float(c - 1) * drift;
    float s = floor((fragCoord.x + off) / u_band) + floor(fragCoord.y / u_band);
    float on = (mod(mod(s, 2.0) + 2.0, 2.0) == 0.0) ? 1.0 : 0.0;
    sum += channelColor(c) * on;
  }

  // §6 u_modActive gate: static branch clamps the additive sum exactly like the
  // CPU path; the modulated branch is identical here (additive combine is smooth).
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = min(sum, vec3(1.0));
  } else {
    rgb = min(sum, vec3(1.0));
  }

  outColor = vec4(rgb, 1.0);
}
