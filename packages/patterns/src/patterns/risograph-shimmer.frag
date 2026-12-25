// =============================================================================
//   risograph-shimmer — shimmering risograph grain layers (animated)
//   print-halftone-dither family, batch basic-200 (Epic pgen#2960 Wave 6)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Loader prepends the
//   standard lib chunks — DO NOT redeclare. transform provides patternFragCoord().
//
//   NO TIME MATH IN THIS SHADER. Motion comes from host-resolved u_shimmerPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel (same grain hash, same ink threshold).
//
//   Uniforms — list/order MUST match buildUniforms() in risograph-shimmer.ts.

uniform float u_grain;        // grain cell size px (= BASE_GRAIN / granularity)
uniform float u_shimmerPhase; // host-resolved shimmer phase (neutral 0 = static)
uniform float u_inkDensity;   // base ink coverage threshold

// Deterministic 2D hash → [0,1). CPU twin: hash01() in risograph-shimmer.ts.
float hash01(float ix, float iy) {
  float s = sin(ix * 127.1 + iy * 311.7) * 43758.5453;
  return s - floor(s);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float gx = floor(fragCoord.x / u_grain);
  float gy = floor(fragCoord.y / u_grain);

  float a = hash01(gx, gy);
  float b = hash01(gx + 17.0, gy + 31.0);

  float thresh = u_inkDensity + 0.2 * sin(u_shimmerPhase);

  vec3 bg = paletteRGB(0);
  vec3 inkA = paletteRGB(2);
  vec3 inkB = paletteRGB(4);

  // §6 u_modActive gate: static branch uses hard thresholds (byte-stable vs CPU);
  // modulated branch softens the A-layer edge for a smoother shimmer.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = bg;
    if (a < thresh) rgb = inkA;
    if (b < thresh * 0.6) rgb = inkB;
  } else {
    float edgeA = smoothstep(thresh + 0.03, thresh - 0.03, a);
    rgb = mix(bg, inkA, edgeA);
    if (b < thresh * 0.6) rgb = inkB;
  }

  outColor = vec4(rgb, 1.0);
}
