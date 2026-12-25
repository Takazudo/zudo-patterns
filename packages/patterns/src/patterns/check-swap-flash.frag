// =============================================================================
//   check-swap-flash — checkerboard whose two colors swap on a pulse (animated)
//   GLSL Animated Patterns — checks-plaids batch (basic-145, pgen#2944)
// =============================================================================
//
//   Standard lib chunks are prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — motion comes from host-resolved u_swap (0..1 cross-fade).
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel (hard parity, swap pinned to its default 0).

uniform float u_cellScale;      // px per cell = baseCell * granularity
uniform float u_baseCellScale;  // pre-granularity base cell (root-point recenter)
uniform float u_swap;           // host-resolved swap phase 0..1 (motion carrier)
uniform float u_colorA;         // fg index for parity-even checks (0..6)
uniform float u_colorB;         // fg index for parity-odd checks (0..6)

void main() {
  vec2 fragCoord = patternFragCoord();

  // Granularity Root Point — anchor cell scale about canvas center.
  vec2 c = u_resolution * 0.5;
  vec2 wp = (fragCoord - c) + c * (u_baseCellScale / u_cellScale);
  vec2 cell = floor(wp / u_cellScale);
  float parity = mod(cell.x + cell.y, 2.0);

  int ia = clamp(int(u_colorA) + 1, 0, PALETTE_SIZE - 1);
  int ib = clamp(int(u_colorB) + 1, 0, PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — swap pinned to 0, hard pick. Must match CPU generate().
    rgb = (parity < 0.5) ? paletteRGB(ia) : paletteRGB(ib);
  } else {
    // Animated branch — cross-fade each cell toward the opposite color by u_swap.
    vec3 even = mix(paletteRGB(ia), paletteRGB(ib), u_swap);
    vec3 odd = mix(paletteRGB(ib), paletteRGB(ia), u_swap);
    rgb = (parity < 0.5) ? even : odd;
  }

  outColor = vec4(rgb, 1.0);
}
