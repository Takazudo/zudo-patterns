// =============================================================================
//   tile-shimmer-diagonal-sweep — square tile grid with a diagonal shimmer band
//   sweeping across (animated) — epic pgen#2956, batch basic-154 sub pgen#2964
// =============================================================================
//   Lib chunks are prepended by the loader — DO NOT redeclare. NO TIME MATH —
//   u_sweepPhase is host-resolved. u_modActive==0.0 must byte-match CPU.
//   u_timeSec is available from the lib but MUST NOT be used for motion.

uniform float u_sweepPhase;   // host-resolved diagonal sweep offset
uniform float u_tileScale;    // tiles across the short edge
uniform float u_shimmerWidth; // width of the bright band (in diagonal units)

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float cell = shortEdge / u_tileScale;

  float col = floor(fragCoord.x / cell);
  float row = floor(fragCoord.y / cell);

  // Per-tile base color bucket from (col*3 + row*5) into the fg palette.
  float baseBand = col * 3.0 + row * 5.0;
  int baseBucket = int(mod(baseBand, float(PALETTE_SIZE - 1)));
  baseBucket = clamp(baseBucket, 0, PALETTE_SIZE - 2) + 1;
  vec3 base = paletteRGB(baseBucket);

  // Diagonal coordinate of the tile, normalized to [0,1) by the grid size.
  float gridSpan = u_tileScale + u_tileScale; // col + row range proxy
  float diag = (col + row) / gridSpan;
  float swept = fract(diag - u_sweepPhase);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard step: inside the band → brighten one notch.
    float lit = step(swept, u_shimmerWidth);
    rgb = mix(base, min(base * 1.8 + 0.15, vec3(1.0)), lit);
  } else {
    // Animated branch — smooth triangular falloff around the band.
    float d = min(swept, 1.0 - swept);
    float glow = 1.0 - clamp(d / max(u_shimmerWidth, 0.0001), 0.0, 1.0);
    rgb = mix(base, min(base * 1.8 + 0.15, vec3(1.0)), glow);
  }

  outColor = vec4(rgb, 1.0);
}
