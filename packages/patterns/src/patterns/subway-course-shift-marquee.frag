// =============================================================================
//   subway-course-shift-marquee — subway-tile courses scroll horizontally like a
//   marquee (animated) — epic pgen#2956, batch basic-154 sub pgen#2964
// =============================================================================
//   Lib chunks prepended by loader — DO NOT redeclare. NO TIME MATH —
//   u_shiftPhase host-resolved. u_modActive==0.0 must byte-match CPU generate().
//   u_timeSec is available from the lib but MUST NOT be used for motion.

uniform float u_shiftPhase;   // host-resolved marquee shift (in cells)
uniform float u_brickScale;   // courses across the short edge
uniform float u_aspect;       // tile width:height ratio
uniform float u_groutWidth;   // grout fraction of a cell

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float cellH = shortEdge / u_brickScale;
  float cellW = cellH * u_aspect;

  float row = floor(fragCoord.y / cellH);
  // Alternating courses scroll in opposite directions (subway marquee feel).
  float dir = mod(row, 2.0) < 0.5 ? 1.0 : -1.0;
  float shift = u_shiftPhase * dir * cellW;

  float u = (fragCoord.x + shift) / cellW;
  float col = floor(u);
  float fx = fract(u);
  float fy = fract(fragCoord.y / cellH);
  bool grout = fx < u_groutWidth || fy < u_groutWidth;

  int bucket = int(mod(row * 3.0 + col, float(PALETTE_SIZE - 1)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 2) + 1;

  vec3 rgb;
  if (grout) {
    rgb = paletteRGB(0);
  } else if (u_modActive == 0.0) {
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — soft grout edge for a smoother scroll.
    float edge = smoothstep(u_groutWidth, u_groutWidth + 0.02, min(fx, fy));
    rgb = mix(paletteRGB(0), paletteRGB(bucket), edge);
  }

  outColor = vec4(rgb, 1.0);
}
