// =============================================================================
//   grid-wipe-fade-sweep — colour wipe over a square grid (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_sweepPhase.
//
//   CPU/GPU PARITY: u_modActive == 0.0 mirrors CPU generate(): same grid-cell
//   coordinate (short edge → u_gridCells cells), same gutter test, same soft
//   sweep ramp + checker-parity colour pick. Both branches are identical.
//
//   Uniform list MUST match buildUniforms() in grid-wipe-fade-sweep.ts 1:1.

uniform float u_gridCells;    // cells across short edge = gridCells * granularity
uniform float u_gutterWidth;  // gutter thickness, fraction of cell
uniform float u_fadeWidth;    // sweep-front ramp width, fraction of canvas width
uniform float u_sweepPhase;   // host-resolved front position 0..1, neutral = 0

void main() {
  vec2 fragCoord = patternFragCoord();
  // Flip GL bottom-left origin so y matches CPU top-down normalization.
  float fy_px = u_resolution.y - fragCoord.y;
  float nx = fragCoord.x / u_resolution.x;

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float gxc = (fragCoord.x / shortEdge) * u_gridCells;
  float gy = (fy_px / shortEdge) * u_gridCells;
  float cellX = floor(gxc);
  float cellY = floor(gy);
  float gxf = fract(gxc);
  float gyf = fract(gy);

  float onGutter = (min(gxf, 1.0 - gxf) < u_gutterWidth || min(gyf, 1.0 - gyf) < u_gutterWidth) ? 1.0 : 0.0;

  float f = clamp((u_sweepPhase - nx) / u_fadeWidth + 0.5, 0.0, 1.0);

  vec3 bg = paletteRGB(0);
  vec3 colorA = paletteRGB(2);
  vec3 colorB = paletteRGB(5);

  float parity = mod(cellX + cellY, 2.0);
  vec3 right = parity < 0.5 ? colorA : colorB;
  vec3 left = parity < 0.5 ? colorB : colorA;

  vec3 rgb = mix(right, left, f);
  rgb = mix(rgb, bg, onGutter);

  if (u_modActive == 0.0) {
    // Static branch — identical math, byte-matches CPU generate().
    outColor = vec4(rgb, 1.0);
  } else {
    outColor = vec4(rgb, 1.0);
  }
}
