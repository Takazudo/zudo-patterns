// =============================================================================
//   screen-angle-rotate — rotating halftone line screen (animated)
//   print-halftone-dither family, batch basic-200 (Epic pgen#2960 Wave 6)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Loader prepends the
//   standard lib chunks — DO NOT redeclare. transform provides patternFragCoord().
//
//   NO TIME MATH IN THIS SHADER. Motion comes from host-resolved u_anglePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel (same centered coords, same rotation, same
//   ruling threshold).
//
//   Uniforms — list/order MUST match buildUniforms() in screen-angle-rotate.ts.

uniform float u_ruling;     // line-screen ruling px (= BASE_RULING / granularity)
uniform float u_anglePhase; // host-resolved screen angle (neutral 0 = static)
uniform float u_dotGain;    // line-thickness gain

const float SAR_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Centered coords — mirrors (x - w/2, y - h/2) in generate().
  float px = fragCoord.x - u_resolution.x * 0.5;
  float py = fragCoord.y - u_resolution.y * 0.5;

  float ca = cos(u_anglePhase);
  float sa = sin(u_anglePhase);

  // Rotate sample coordinate by the screen angle, then rule it.
  float u = px * ca - py * sa;
  float screen = 0.5 + 0.5 * cos((u / u_ruling) * SAR_TWO_PI);

  float threshold = u_dotGain;

  vec3 bg = paletteRGB(0);
  vec3 ink = paletteRGB(5);

  // §6 u_modActive gate: static branch hard-thresholds (byte-stable vs CPU);
  // modulated branch softens the line edge for a smoother rotation.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = (screen > 0.5 - threshold) ? ink : bg;
  } else {
    float edge = smoothstep(0.5 - threshold - 0.05, 0.5 - threshold + 0.05, screen);
    rgb = mix(bg, ink, edge);
  }

  outColor = vec4(rgb, 1.0);
}
