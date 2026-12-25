// =============================================================================
//   halftone-dot-throb — pulsing halftone dot grid (animated)
//   print-halftone-dither family, batch basic-200 (Epic pgen#2960 Wave 6)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends
//   standard lib chunks (precision, uniforms, transform, hash, palette, …) —
//   DO NOT redeclare. transform provides patternFragCoord().
//
//   NO TIME MATH IN THIS SHADER. Motion comes from host-resolved u_dotPhase;
//   the host runs resolveModulatedParams BEFORE buildUniforms.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel (same cell math, same hard radius threshold).
//
//   Uniforms — bound JS-side by buildUniforms() in halftone-dot-throb.ts; the
//   list and order MUST match the .ts return.

uniform float u_cell;     // dot-grid cell size in px (= BASE_CELL / granularity)
uniform float u_dotPhase; // host-resolved throb phase (neutral 0 = static)
uniform float u_dotAmp;   // radius swing amplitude

void main() {
  vec2 fragCoord = patternFragCoord();

  float cx = floor(fragCoord.x / u_cell);
  float cy = floor(fragCoord.y / u_cell);
  float localX = (fragCoord.x - cx * u_cell) / u_cell - 0.5;
  float localY = (fragCoord.y - cy * u_cell) / u_cell - 0.5;

  float dist = length(vec2(localX, localY)) * 2.0;
  float baseR = 0.5;

  // Cell-stable color index from integer cell coords (seed-independent).
  float idxF = mod(mod(cy * 3.0 + cx * 5.0, 7.0) + 7.0, 7.0) + 1.0; // 1..7
  int colorIdx = clamp(int(idxF), 1, PALETTE_SIZE - 1);

  vec3 bg = paletteRGB(0);
  vec3 fg = paletteRGB(colorIdx);

  // §6 u_modActive gate: static branch uses the hard radius threshold so the
  // GPU render is byte-identical to CPU generate(); modulated branch softens.
  vec3 rgb;
  if (u_modActive == 0.0) {
    float radius = baseR + u_dotAmp * cos(u_dotPhase);
    rgb = (dist <= radius) ? fg : bg;
  } else {
    float radius = baseR + u_dotAmp * cos(u_dotPhase);
    float edge = smoothstep(radius + 0.04, radius - 0.04, dist);
    rgb = mix(bg, fg, edge);
  }

  outColor = vec4(rgb, 1.0);
}
