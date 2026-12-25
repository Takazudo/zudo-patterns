// =============================================================================
//   grout-line-breathe-pulse — tile grid whose grout lines breathe in width
//   (animated) — epic pgen#2956, batch basic-154 sub pgen#2964
// =============================================================================
//   Lib chunks prepended by loader — DO NOT redeclare. NO TIME MATH —
//   u_breathePhase host-resolved. u_modActive==0.0 must byte-match CPU.
//   u_timeSec is available from the lib but MUST NOT be used for motion.

uniform float u_breathePhase; // host-resolved breathe phase
uniform float u_tileScale;    // tiles across the short edge
uniform float u_groutBase;    // baseline grout fraction
uniform float u_breatheAmp;   // grout width swing amplitude

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float cell = shortEdge / u_tileScale;

  float col = floor(fragCoord.x / cell);
  float row = floor(fragCoord.y / cell);
  float fx = fract(fragCoord.x / cell);
  float fy = fract(fragCoord.y / cell);

  int bucket = int(mod(col * 3.0 + row * 7.0, float(PALETTE_SIZE - 1)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 2) + 1;

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — grout width uses the cosine of the static phase (hard).
    float gw = u_groutBase + u_breatheAmp * cos(u_breathePhase * 6.28318530718);
    gw = clamp(gw, 0.0, 0.49);
    float grout = step(fx, gw) + step(fy, gw);
    rgb = grout > 0.0 ? paletteRGB(0) : paletteRGB(bucket);
  } else {
    // Animated branch — same width, softened edge for a smoother breathe.
    float gw = u_groutBase + u_breatheAmp * cos(u_breathePhase * 6.28318530718);
    gw = clamp(gw, 0.0, 0.49);
    float edge = smoothstep(gw, gw + 0.02, min(fx, fy));
    rgb = mix(paletteRGB(0), paletteRGB(bucket), edge);
  }

  outColor = vec4(rgb, 1.0);
}
