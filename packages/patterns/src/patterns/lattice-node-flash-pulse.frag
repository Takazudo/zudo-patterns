// =============================================================================
//   lattice-node-flash-pulse — pulsing grid intersection dots (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_pulsePhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same grid-cell
//   coordinate (short edge → u_gridCells cells), same distance-to-nearest-node
//   hard dot test, same pulse brightness composite. Both branches identical.
//
//   Uniform list MUST match buildUniforms() in lattice-node-flash-pulse.ts 1:1.

uniform float u_gridCells;   // cells across short edge = gridCells * granularity
uniform float u_dotRadius;   // dot radius = distance-to-node threshold
uniform float u_pulsePhase;  // host-resolved pulse -1..1, neutral = 0

void main() {
  vec2 fragCoord = patternFragCoord();
  // Flip GL bottom-left origin so y matches CPU top-down normalization.
  float fy_px = u_resolution.y - fragCoord.y;

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float gx = (fragCoord.x / shortEdge) * u_gridCells;
  float gy = (fy_px / shortEdge) * u_gridCells;
  float fx = fract(gx);
  float fyc = fract(gy);
  float dcx = min(fx, 1.0 - fx);
  float dcy = min(fyc, 1.0 - fyc);
  float distNode = sqrt(dcx * dcx + dcy * dcy);
  float onDot = (distNode < u_dotRadius) ? 1.0 : 0.0;

  float b = clamp(0.4 + 0.6 * (0.5 + 0.5 * u_pulsePhase), 0.0, 1.0);

  vec3 bg = paletteRGB(0);
  vec3 dotColor = paletteRGB(4);
  vec3 rgb = mix(bg, mix(bg, dotColor, b), onDot);

  if (u_modActive == 0.0) {
    // Static branch — identical math, byte-matches CPU generate().
    outColor = vec4(rgb, 1.0);
  } else {
    outColor = vec4(rgb, 1.0);
  }
}
