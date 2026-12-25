// =============================================================================
//   check-ripple-warp — checkerboard warped by a travelling ripple (animated)
//   GLSL Animated Patterns — checks-plaids batch (basic-145, pgen#2944)
// =============================================================================
//
//   Standard lib chunks are prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the ripple travels via host-resolved u_phase.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;      // px per cell = baseCell * granularity
uniform float u_baseCellScale;  // pre-granularity base cell (root-point recenter)
uniform float u_phase;          // host-resolved ripple phase (radians; motion carrier)
uniform float u_amp;            // ripple amplitude in cells
uniform float u_freq;           // ripple spatial frequency (rings across the field)
uniform float u_fgIndex;        // fg index for the lit checks (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  // Granularity Root Point recenter.
  vec2 wp = (fragCoord - c) + c * (u_baseCellScale / u_cellScale);

  // Radial distance (in cells) from canvas center drives the ripple.
  vec2 rel = (fragCoord - c) / u_cellScale;
  float dist = length(rel);
  float warp = u_amp * sin(dist * u_freq - u_phase);

  // Warp both axes outward along the radial direction.
  vec2 dir = (dist > 0.0001) ? rel / dist : vec2(0.0);
  vec2 cellf = wp / u_cellScale + dir * warp;

  vec2 cell = floor(cellf);
  float parity = mod(cell.x + cell.y, 2.0);

  // Static and animated branches are identical here — the motion lives entirely
  // in the host-resolved u_phase warp, so parity already carries it (crisp edges).
  int idx = (parity < 0.5) ? 0 : clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
