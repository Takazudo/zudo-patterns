// =============================================================================
//   lattice-dash-marquee — marching dashes along a square lattice (animated)
//   Grids & Lattices family, animated batch basic-144 (pgen#2942)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended — DO NOT redeclare. `transform` provides patternFragCoord();
//   `palette` provides paletteRGB() and PALETTE_SIZE.
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_marchPhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same grid-cell
//   coordinate (short edge → u_gridCells cells), same hard line test, same
//   hard dash fract test. Both branches are identical (the ink is a hard step).
//
//   Uniform list MUST match buildUniforms() in lattice-dash-marquee.ts 1:1.

uniform float u_gridCells;   // cells across short edge = gridCells * granularity
uniform float u_lineWidth;   // grid line thickness, fraction of cell
uniform float u_dashFreq;    // dash count per cell along the line
uniform float u_dashRatio;   // dash duty, fraction of period inked
uniform float u_marchPhase;  // host-resolved dash advance, neutral = 0

void main() {
  vec2 fragCoord = patternFragCoord();
  // Flip GL bottom-left origin so y matches CPU top-down normalization.
  float fy_px = u_resolution.y - fragCoord.y;

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float gx = (fragCoord.x / shortEdge) * u_gridCells;
  float gy = (fy_px / shortEdge) * u_gridCells;
  float fx = fract(gx);
  float fyc = fract(gy);
  float dx = min(fx, 1.0 - fx);
  float dy = min(fyc, 1.0 - fyc);
  float half_w = u_lineWidth * 0.5;

  // Vertical line: along-coord is gy. Horizontal line: along-coord is gx.
  float inkV = (fract(gy * u_dashFreq + u_marchPhase) < u_dashRatio) ? 1.0 : 0.0;
  float onV = (dx < half_w ? 1.0 : 0.0) * inkV;
  float inkH = (fract(gx * u_dashFreq + u_marchPhase) < u_dashRatio) ? 1.0 : 0.0;
  float onH = (dy < half_w ? 1.0 : 0.0) * inkH;
  float ink = max(onV, onH);

  vec3 bg = paletteRGB(0);
  vec3 ln = paletteRGB(3);

  vec3 rgb = mix(bg, ln, ink);

  if (u_modActive == 0.0) {
    // Static branch — identical math, byte-matches CPU generate().
    outColor = vec4(rgb, 1.0);
  } else {
    outColor = vec4(rgb, 1.0);
  }
}
