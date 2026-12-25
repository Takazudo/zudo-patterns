// =============================================================================
//   lattice-trace-reveal — grid draw-on with a reveal front (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_revealPhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same grid-cell
//   coordinate (short edge → u_gridCells cells), same hard line test, same
//   reveal-front threshold. Both branches are identical (the reveal is binary).
//
//   Uniform list MUST match buildUniforms() in lattice-trace-reveal.ts 1:1.

uniform float u_gridCells;    // cells across short edge = gridCells * granularity
uniform float u_lineWidth;    // grid line thickness, fraction of cell
uniform float u_revealPhase;  // host-resolved reveal front 0..1, neutral = 0

void main() {
  vec2 fragCoord = patternFragCoord();
  // Flip GL bottom-left origin so y matches CPU top-down normalization.
  float fy_px = u_resolution.y - fragCoord.y;
  float ny = fy_px / u_resolution.y;

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float gx = (fragCoord.x / shortEdge) * u_gridCells;
  float gy = (fy_px / shortEdge) * u_gridCells;
  float fx = fract(gx);
  float fyc = fract(gy);
  float dx = min(fx, 1.0 - fx);
  float dy = min(fyc, 1.0 - fyc);
  float half_w = u_lineWidth * 0.5;
  float onLine = (dx < half_w || dy < half_w) ? 1.0 : 0.0;

  // Reveal front: grid is drawn only above the front position.
  float revealed = (ny <= u_revealPhase) ? 1.0 : 0.0;

  vec3 bg = paletteRGB(0);
  vec3 ln = paletteRGB(2);

  float visible = onLine * revealed;
  vec3 rgb = mix(bg, ln, visible);

  if (u_modActive == 0.0) {
    // Static branch — identical math, byte-matches CPU generate().
    outColor = vec4(rgb, 1.0);
  } else {
    outColor = vec4(rgb, 1.0);
  }
}
