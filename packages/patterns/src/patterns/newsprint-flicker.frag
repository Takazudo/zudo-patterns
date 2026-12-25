// =============================================================================
//   newsprint-flicker — flickering newsprint dot grid (animated)
//   print-halftone-dither family, batch basic-200 (Epic pgen#2960 Wave 6)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Loader prepends the
//   standard lib chunks — DO NOT redeclare. transform provides patternFragCoord().
//
//   NO TIME MATH IN THIS SHADER. Motion comes from host-resolved u_flickerPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel (same cell math, same per-cell hash phase, same
//   hard radius threshold).
//
//   Uniforms — list/order MUST match buildUniforms() in newsprint-flicker.ts.

uniform float u_cell;         // newsprint cell size px (= BASE_CELL / granularity)
uniform float u_flickerPhase; // host-resolved flicker phase (neutral 0 = static)
uniform float u_flickerDepth; // dot-radius flicker amplitude

const float NF_TWO_PI = 6.28318530717958647692;

// Deterministic 2D hash → [0,1). CPU twin: hash01() in newsprint-flicker.ts.
float hash01(float ix, float iy) {
  float s = sin(ix * 269.5 + iy * 183.3) * 43758.5453;
  return s - floor(s);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float cx = floor(fragCoord.x / u_cell);
  float cy = floor(fragCoord.y / u_cell);
  float localX = (fragCoord.x - cx * u_cell) / u_cell - 0.5;
  float localY = (fragCoord.y - cy * u_cell) / u_cell - 0.5;

  float dist = length(vec2(localX, localY)) * 2.0;
  float baseR = 0.55;

  float cellHash = hash01(cx, cy);
  float radius = baseR + u_flickerDepth * cos(u_flickerPhase + cellHash * NF_TWO_PI);

  vec3 bg = paletteRGB(0);
  vec3 ink = paletteRGB(6);

  // §6 u_modActive gate: static branch uses the hard radius threshold so the GPU
  // render is byte-identical to CPU generate(); modulated branch softens it.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = (dist <= radius) ? ink : bg;
  } else {
    float edge = smoothstep(radius + 0.04, radius - 0.04, dist);
    rgb = mix(bg, ink, edge);
  }

  outColor = vec4(rgb, 1.0);
}
