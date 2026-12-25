// =============================================================================
//   dither-flow — flowing ordered-dither field (animated)
//   print-halftone-dither family, batch basic-200 (Epic pgen#2960 Wave 6)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Loader prepends the
//   standard lib chunks — DO NOT redeclare. transform provides patternFragCoord().
//
//   NO TIME MATH IN THIS SHADER. Motion comes from host-resolved u_flowPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel (same dither-pixel quantization, same Bayer
//   threshold, same ramp).
//
//   Uniforms — list/order MUST match buildUniforms() in dither-flow.ts.

uniform float u_pixel;     // dither pixel size px (= BASE_PIXEL / granularity)
uniform float u_flowPhase; // host-resolved flow phase (neutral 0 = static)
uniform float u_rampScale; // diagonal ramp frequency

// 4×4 Bayer threshold (0..15) for ordered dither. CPU twin: BAYER[] in the .ts.
float bayer(int bx, int by) {
  int i = by * 4 + bx;
  float v[16];
  v[0]=0.0;  v[1]=8.0;  v[2]=2.0;  v[3]=10.0;
  v[4]=12.0; v[5]=4.0;  v[6]=14.0; v[7]=6.0;
  v[8]=3.0;  v[9]=11.0; v[10]=1.0; v[11]=9.0;
  v[12]=15.0;v[13]=7.0; v[14]=13.0;v[15]=5.0;
  return v[i];
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float px = floor(fragCoord.x / u_pixel);
  float py = floor(fragCoord.y / u_pixel);

  float shortEdge = min(u_resolution.x, u_resolution.y);

  // Diagonal ramp [0,1), shifted by the host-resolved flow phase. The CPU twin
  // recomputes the quantized pixel position (px*pixel) before dividing — match it.
  float t = ((px * u_pixel) + (py * u_pixel)) / shortEdge * u_rampScale + u_flowPhase;
  float ramp = t - floor(t);

  int bx = int(mod(mod(px, 4.0) + 4.0, 4.0));
  int by = int(mod(mod(py, 4.0) + 4.0, 4.0));
  float threshold = (bayer(bx, by) + 0.5) / 16.0;

  vec3 bg = paletteRGB(0);
  vec3 ink = paletteRGB(6);

  // §6 u_modActive gate: static branch hard-thresholds (byte-stable vs CPU);
  // modulated branch softens the dither edge for smoother flow.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = (ramp > threshold) ? ink : bg;
  } else {
    float edge = smoothstep(threshold - 0.06, threshold + 0.06, ramp);
    rgb = mix(bg, ink, edge);
  }

  outColor = vec4(rgb, 1.0);
}
