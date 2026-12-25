// =============================================================================
//   brick-stack-lay-on — running-bond bricks lay on course-by-course (animated)
//   epic pgen#2956, batch basic-154 sub pgen#2964
// =============================================================================
//   Lib chunks prepended by loader — DO NOT redeclare. NO TIME MATH —
//   u_layPhase host-resolved. u_modActive==0.0 must byte-match CPU generate().
//   u_timeSec is available from the lib but MUST NOT be used for motion.

uniform float u_layPhase;     // host-resolved build progress [0,1]-ish
uniform float u_brickScale;   // brick courses across the short edge
uniform float u_aspect;       // brick width:height ratio

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float cellH = shortEdge / u_brickScale;
  float cellW = cellH * u_aspect;

  float row = floor(fragCoord.y / cellH);
  float shift = mod(row, 2.0) * 0.5 * cellW;
  float col = floor((fragCoord.x + shift) / cellW);

  // Build threshold scans from the bottom up. Rows below threshold are laid on.
  float laid = fract(u_layPhase) * u_brickScale;
  // Row index counted from the bottom (so wall builds upward).
  float rowsTotal = ceil(u_resolution.y / cellH);
  float fromBottom = rowsTotal - 1.0 - row;

  float baseBand = row * 2.0 + col;
  int bucket = int(mod(baseBand, float(PALETTE_SIZE - 1)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 2) + 1;

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard reveal: laid bricks colored, rest background.
    float on = step(fromBottom, laid);
    rgb = mix(paletteRGB(0), paletteRGB(bucket), on);
  } else {
    // Animated branch — soft fade-in at the build frontier.
    float on = clamp(laid - fromBottom + 1.0, 0.0, 1.0);
    rgb = mix(paletteRGB(0), paletteRGB(bucket), on);
  }

  outColor = vec4(rgb, 1.0);
}
